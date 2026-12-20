# Render jobs

Release `0.6.0` includes five MCP tools for asynchronous image and video rendering.

## Agent workflow

1. Install `crucible` with `npm install crucible@npm:@codepawlhq/crucible@0.7.0`.
2. Launch `npx crucible-mcp --backend cpu --jobs C:/projects/my-scene/render-jobs`.
3. Create a scene and inspect its current revision.
4. Submit `scene_render_submit` with the session ID, current revision and render settings.
5. Poll `scene_render_status` with `jobId` alone until the job reaches a terminal state. Omit `sessionId`. On completion the concise response names `scene_render_result` in `nextTool` if available.
6. Read `scene_render_result` after completion to obtain output paths, and SHA-256 hashes with `response_format: "detailed"`. The answer attaches the PNG, JPEG and WebP images of a job of up to 8 files (up to 1 MiB each) as images, whatever `response_format` is, and adds a resource link to each file; a job of more than 8 files attaches none, because a harness that keeps the transcript pays for every picture on each later turn. Pass `images: false` to get the paths, sizes and metrics only, or `images` as a list of up to 8 artifact indexes (counted from 0) to attach just those frames of a large job. Video is never attached.
7. Release unwanted outputs with `scene_render_release`.

For MP4 jobs, FFmpeg must be on PATH or configured with `--ffmpeg` and an absolute executable path.
The job store must be private, absolute and dedicated to this runtime.
The store records UUIDs that `scene_capabilities` lists after a restart.

Artifact publication checks that the opened file still matches the checked path before
hashing, and rejects linked artifacts or bytes changed during the read. On Windows,
a path stat can report device `0` while the opened handle reports a volume serial
(observed on Node 22.13.1). In that case the inode must still match. Reported device
mismatches remain errors on other platforms, and on Windows when the path device is nonzero.

```json
{
  "sessionId": "<session UUID>",
  "expectedRevision": 0,
  "settings": {
    "kind": "video", "width": 640, "height": 360,
    "fps": 24, "duration": 3,
    "animation": { "clip": 0, "start": 1 },
    "rendererTime": { "start": 0, "rate": 1 }
  }
}
```

The runtime captures the source recipe and verified asset bytes before returning a job ID.
The job uses a separate browser page and temporarily leases the single renderer.
While a job runs, these tools fail until it finishes or is cancelled: `scene_create`, `scene_create_asset`, `scene_apply`, `mesh_edit`, `mesh_stack`, `scene_look`, `scene_review`, `scene_checkpoint`, `scene_restore`, `scene_release_checkpoint`, `scene_export_glb`, `scene_export_web`, `scene_dispose` and `scene_render_submit`. Inspection (`scene_inspect`, `mesh_inspect`), `scene_export_recipe` and the `scene_render_*` status, cancel, result and release tools stay available. The error names the running job, how many frames it has done and the two tools to call: `scene_render_status` with its `jobId`, or `scene_render_cancel`.
The source revision, pose and checkpoints survive completion or cancellation.
Cancellation becomes terminal after the owned encoder and job page stop and the preview recovers.

An `image` job is one frame at `motion.start`, so it refuses `duration` and `fps` (they would change nothing); `stills` and `video` jobs read both. `stillCount` needs `stills` and `encoder` and `audio` need `video`.
Video uses H.264 (CPU by default, see `settings.encoder`), even dimensions and one streamed frame at a time.

A video job writes `render.mp4` unless `settings.format` is `webm` or `gif`. `webm` is VP9 at constant quality 32 (yuv420p) in `render.webm`. `gif` is `render.gif` with one palette built from the whole clip (frames are mapped onto it with a Bayer dither, so smooth gradients show some banding) and loops forever. Both take the same fps, duration and size limits as mp4, and both are encoded on the CPU from screenshot frames, so neither takes `audio` or `encoder: "nvenc"`. A GIF frame lasts a whole number of hundredths of a second, so `fps` is at most 50, and because the palette needs every frame in memory, frames x width x height must not exceed 12,500,000 (120 frames at 320x320, for example). The job fails before it draws a frame, naming the encoder, when the ffmpeg it runs lacks `libvpx-vp9` or `gif`; pass `format: "mp4"` then. `format: "mp4"` is the default and is not stored in the settings.
With `settings.encoder` `nvenc`, MCP video frames are encoded in the page by the browser's hardware H.264 encoder in the same task as the draw, and only the encoded chunks travel to Node over one binary WebSocket on the preview server port, where `ffmpeg -c copy` muxes them with the audio (issue #301). Without NVENC, or when the browser cannot encode the size, frames are JPEG screenshots encoded by ffmpeg.
The encoder runs at H.264 quantizer 16 (`DEFAULT_PAGE_ENCODER_QUANTIZER`), and the stream is marked full range BT.709. Against the lossless frames of the same render, 640 by 360 clips reach 37.9 dB PSNR (RGB) and 1280 by 720 reach 39.1 dB at 1.5 to 1.7 times the file size of quantizer 20 (36.8 and 37.9 dB); 4:2:0 chroma caps any H.264 file near 39 to 40 dB.
Colour policy: the browser hands over full-range sRGB frames, so every path where ffmpeg converts the frames itself (jpeg, png or raw GPU readback, on `libx264`, `h264_nvenc` or VP9) scales them to limited-range (16 to 235) BT.709 and tags the stream `tv`, `bt709` primaries, `bt709` transfer and `bt709` matrix, so black reads 16 and white 235 in the file and players show 0 and 255. The in-page encoder is copied without re-encoding, so it stays full range and carries the matching `pc` tag; a player that honours tags shows the same black and white for both.
PNG stills and render passes still use a DevTools screenshot, byte for byte as before.
A job draws on WebGPU when the scene allows it and the settings do not need WebGL2 (`transparent`, `passes`, `mattes`, `png16`, `exr`, `loop`, or a timeline with its own look, coloured dip, crossfade or overlays). A dip through black works on both renderers. The server option `--renderer webgl2` and `--backend cpu` keep every job on WebGL2. `metrics.renderer` (`webgl2` or `webgpu`) says which device drew the frames, with `metrics.rendererFallback` giving the reason when a job could have drawn on WebGPU and did not ([device policy](https://crucible.codepawl.com/device-policy.md)). `metrics.captureSeconds` and `metrics.renderSeconds` report the two costs, and `metrics.videoEncoder` is `browser-h264`, `h264_nvenc` or `libx264`. On the 4,488 frame film at 1280 by 720 on an RTX 3060 (loaded machine, one evening), in-page encoding took 20.6 s in all with 2.2 ms a frame of capture and 2.0 ms of draw, screenshots took 139.6 s (25.1 ms a frame of capture) and reading raw pixels over a WebSocket took 405.1 s (84.8 ms a frame), so pixels never travel to Node.
The render backend can use GPU or CPU. A frame that `--memory` cannot hold at the size asked for fails with both sizes and the `--memory` it needs; it is never rendered smaller.
Results report actual dimensions and measured timings. They do not embed video bytes.

Release `0.8.0` also samples imported character tracks and can layer them over an independently sampled imported clip.

Release `0.7.0` samples recipe-owned [procedural motion](agent-motion.md) with `settings.motion: { start: 0 }`.
Job frames use `start + elapsed`. Omission holds the initial motion pose.
Nonlooping samples must fit the motion duration. Looping samples wrap and remain bounded by 3600 absolute seconds.

Creation and edits author tracks through scene recipes and `set-motion`, before job submission.
Static recipes remain static unless a shader uses renderer time.
Imported clips retain separate absolute sampling through `settings.animation`.

## Compare renderers

1. Run `npm run build:lib`, then `node scripts/check-scene-renderers.mjs` with a WebGPU adapter, Chrome and FFmpeg.
2. Compare frame 6 of each pair in `artifacts/scene-qa`. The script also saves the MP4 files and `metrics.json`.
3. Check `metrics.renderer` and `metrics.rendererFallback` on each job. The MCP server accepts `--renderer auto` and `--renderer webgl2`.

The control, a placed GLB and a shape key can use WebGPU in automatic mode.
A shape key changes morph weights. A mesh that rewrites its position buffer each frame still needs WebGL2.
The sample with `specular: 0.4` uses WebGPU in automatic mode. The sample with `anisotropy: 0.4` still selects WebGL2 for its directional highlights.
Keep the material and deformation when comparing the results.

## Looping video {since 0.28.0}

A video job with `settings.loop` renders a clip whose last frame flows into its first. A player can repeat the file and show no jump.
The job sets [`frame.loop`](https://crucible.codepawl.com/seamless-loop.md) on every frame, so wind, water, fog, rain and sky clouds repeat with the loop.

```json
{
  "expectedRevision": 0,
  "settings": {
    "kind": "video", "width": 1280, "height": 720, "fps": 24,
    "loop": { "seconds": 6, "effects": ["wind", "water", "fog"] }
  }
}
```

The loop length and the effects that loop are the person's choices. Ask for both before you submit, and offer two or three lengths to choose from.
A short loop changes the speed of each effect more than a long one, and a loop of a few seconds holds slow drifts still.
[Looping clips](https://crucible.codepawl.com/seamless-loop.md) lists what each length does to each effect.

| Field | Meaning |
| --- | --- |
| `loop.seconds` | The length of one loop, 0.5 to 60 s. It snaps to a whole number of frames: 3.02 s at 24 fps becomes 3 s. |
| `loop.effects` | The effects that loop, from `wind`, `water`, `fog`, `rain` and `sky`. Without it, all five loop. |
| `duration` | The length of the file. It snaps to a whole number of loops and defaults to one loop. |

The job renders `loops × seconds × fps` frames. The frame at the end is frame 0 again, so the job does not render it.
A job of 6 s at 24 fps writes frames 0 to 143.
The answer of `scene_render_submit` shows the snapped `loop.seconds`, `duration` and `frameCount`, so read them before you report the length.

The result carries the proof in `metrics.loop`:

```json
{ "seconds": 6, "cycles": 1, "frames": 144, "seamStep": 0.237, "normalStep": { "median": 0.258, "max": 0.303 } }
```

A step is the mean change of a pixel between two frames, in 8-bit levels. The job measures it on a copy of the frame whose longer side is 128 pixels.
`normalStep` is the step between neighbouring frames, and `seamStep` is the step from the last frame back to the first.
A `seamStep` at or below `normalStep.max` means the seam moves no more than any other frame.

A `seamStep` well above it means something in view does not loop.
The job adds a `loop-seam` warning to `metrics.diagnostics` when the seam is more than 1.25 times `normalStep.max`.
In one clean loop the seam can be the largest step by a small margin, so the warning leaves that room.
Ocean waves, a flickering light, recipe motion, physics and a moving camera do not loop.
Tell the person the two numbers, and ask what to hold still or leave out when the seam is the larger one.

A job refuses `loop` with a `kind` other than `video` and with `timeline`.
It also refuses a `rendererTime.rate` other than 1. Each error names what to send in place of the refused setting.
A job with no `loop` measures nothing and renders as before.
A looped job took 5 to 8 ms more a frame at 960 by 540 on an RTX 3060. That covers the frame readback and the looped effects.

## Timeline, audio and encoder

A recipe `timeline` plays shots one after another over the recipe's motion clock. It is small on purpose: the video sequence
editor is a non-goal of the engine (`docs/goal.md`), so there are no layers or trimming. Every shot starts with a hard cut: there is no transition effect unless the shot asks for one (`transition`, below).

```json
{ "timeline": { "shots": [
  { "name": "wide", "duration": 20, "camera": { "eye": [0, 3, 14], "target": [0, 0, 0] } },
  { "name": "close", "duration": 20, "motionStart": 1, "camera": { "eye": [0, 0.6, 2.4], "fov": 50 } },
  { "name": "dusk", "duration": 20, "dip": 1 }
] } }
```

| Shot field | Meaning |
| --- | --- |
| `name` | 1 to 24 letters, digits, `-` or `_`, unique. Job metrics list shots by name with their start second. |
| `duration` | 0.1 to 30 s. The timeline holds up to 64 shots and 60 s. |
| `endAt` | A marker name (see below) in place of `duration`: the shot ends at that cue, so `duration` is the marker time minus the shot start. Both may be set only when they agree. |
| `motionStart` | Second of the motion clock the shot starts at. Omitted, the shot reads the motion at its place on the timeline, so a non-looping motion must cover it. Only for recipes with motion, physics or cloth. |
| `camera` | A partial camera (`eye`, `target`, `up`, `fov`, `near`, `far`) on top of the sampled camera. Omitted, the shot keeps the camera of the motion tracks. |
| `focusDistance`, `blur` | Depth of field for this shot: focus distance 0.01 to 100000 m and blur 0 to 1. Each is optional and replaces the recipe `effects.depthOfField` value for the shot only, so a close-up can pull focus without a global setting. A seek into a shot gives the same bytes as the frame in a sequence. |
| `transition` | Default: none, a hard cut. A kind name (`"cut"`, `"dip"`, `"crossfade"`) or `{ kind, duration, easing, color }`. See Transitions below. |
| `dip` | Same as `transition: { "kind": "dip", "duration": n }`; give one of the two, not both. 0.05 to 4 s. The previous shot fades to black over the first half and this one fades up over the second half. The dip dims the finished frame, so fog, glow and bloom reach black at the cut with the lit surfaces. |
| `stageOverride` | Changes the stage for this shot only: `look` (`studio-clean`, `charcoal-rim` or `warm-clay`: a lighting setup, a display look and a sky gradient), `background` (`#rrggbb`, the colour you see behind the scene: drawn flat with no sky, lighting or tone map in the way, so the corner pixel matches the hex within a few levels; the scene's lights and reflections still take a sky of that colour. Given beside a `look` it applies only when it differs from that look's own background, which keeps the look's sky gradient), `exposure` (0.01 to 16, wins over the preset) and `hiddenNodes` (up to 64 node ids from the scene; each hides with everything under it, and leaves the shadows, the reflections of glossy metal, the light bake and the floor sky in that shot, so a hidden box keeps no bounce light and no contact shading, also in a scene whose bake settles in slices after an edit and in one with `bake.rebake`, where the settled or sampled bake equals a one-shot bake of the same hidden set; a node with `visible: false`, or in a hidden collection, leaves them for the whole render in the same way). Every field is optional. The next shot goes back to the recipe unless it sets its own. Other keys, `nodeOverrides` included, are refused with the list above. |
| `mode` | `3d`, `2d` or `hybrid` (default `hybrid`). Render jobs ignore this field. |

### Transitions

A shot has no transition unless it names one, so the default is a hard cut. `timeline.aspect` (`"16:9"`, `"9:16"` or `"1:1"`) is an optional framing hint; a job still takes its own `width` and `height`.

| `transition` field | Meaning |
| --- | --- |
| `kind` | `cut` (the default), `dip` or `crossfade`. A bare name such as `"crossfade"` uses 0.5 s. |
| `duration` | 0.05 to 4 s, default 0.5. A dip window is centred on the cut (half before it, half after), like `dip: n`. A crossfade takes the first `duration` seconds of the incoming shot, so it must fit inside that shot (and leave room for a dip into the next shot). The first shot cannot crossfade. |
| `easing` | `linear` or `smooth` (smoothstep). Default `linear` for a dip (what `dip: n` always did) and `smooth` for a crossfade. |
| `color` | Dip only: linear RGB `[r, g, b]` from 0 to 1, default black. A dip mixes the finished frame toward it. |

A crossfade blends the live outgoing shot into the incoming one: the outgoing shot keeps running past its end on its own motion clock, so a non-looping motion must cover that extra `duration` (a clear error says by how much). The page draws both shots, then mixes the 8-bit display colour in one composite step. A crossfade, or a dip through a colour other than black, is refused together with render passes, mattes, transparent output and `png16` or `exr` output, because the mix does not hold exact values or alpha. Frames outside a transition skip the composite, so a timeline without one renders as before. `sampleFilmTimeline` stays stateless: during a crossfade it returns `blend: { shotIndex, motionTime, camera, depthOfField, mix }` for the outgoing shot (`mix` 0 is all outgoing, 1 all incoming).

A crossfade draws the outgoing shot with its own `stageOverride` and the incoming shot with its own, then mixes the two frames. A shot with no `stageOverride` draws exactly as before. Changing `look` between shots recompiles the display shaders at the cut, so a crossfade between two different looks is slower than one between shots that share a look. `sampleFilmTimeline` returns the resolved `stage` (`{ mode, look, environment, background, exposure, hiddenNodes }`) for a shot that sets `mode` or `stageOverride`, and `blend.stage` for the outgoing shot of a crossfade. The look presets are in `src/film-look-presets.js`.

### Titles, captions and callouts

A shot may list `overlays` (up to 8), text drawn over the finished frame. The default is none, and a timeline without them renders byte for byte as before. Each entry:

| Field | Meaning |
| --- | --- |
| `type` | `title`, `caption` or `callout`. Pictures and clips (`frame2d`, `image`, `video`) are refused: MCP has no media input path. |
| `text` | 1 to 200 characters, any Unicode (Vietnamese works). No line breaks; long text wraps. A title may add `subtitle`, same limits. |
| `start`, `duration` | Seconds inside the shot. Default: the whole shot. |
| `fadeIn`, `fadeOut` | Seconds, 0 to 5, default 0 (the text cuts on and off). Smoothstep ramps; both must fit in `duration`. |
| `placement` | `top`, `center` or `bottom` (title: `center`, caption: `bottom`), or `position: [x, y]` (0 to 1, the centre of the text). Not both. A callout sits beside its target. |
| `style` | `size` (fraction of the frame height, 0.02 to 0.3; title 0.08, caption 0.045, callout 0.04), `color` (sRGB hex `"#fff"` or `[r, g, b]` 0 to 1, default white), `background` (`"none"` or `{ color, opacity }`; captions and callouts default to a dark box, titles to none), `weight` (`regular` or `bold`), `align` (`left`, `center`, `right`). |
| `target`, `lineColor` | Callout only. `target` is a node id (the centre of its bounding box, which follows its motion, and for a skinned or morphed mesh its drawn pose, not the rest pose) or a world point `[x, y, z]`; a node the scene lacks is refused. `lineColor` colours the line and pin. A target behind the camera hides the callout. |

Unknown keys are refused with the allowed list. The page paints the text in Inter, loaded from the bundled fonts before the first overlay frame, and lays it out with measured glyph widths (`docs/canvas2d-overlay.md`). Overlays work in video, stills and image jobs. They cannot be combined with passes, transparent output, mattes, multilayer files, png16 or exr, because the text is drawn over the 8-bit display frame. They are drawn last, after a crossfade or dip, and fade with a dip by the same amount as the picture, so a title goes dark with a dip to black and gives way to the colour of a coloured dip. Layout findings (text out of frame, overlapping text, text under 14 px tall) land in the job metrics `diagnostics`. `scene_look` and `scene_review` do not sample the timeline, so they show no overlays; render an image job at the time you want to see.

### Markers

The timeline names cue times in timeline seconds, so cuts can sit on the beat of a score you already have. `markers` is a list of `{ name, time }` (names as for shots, up to 256 markers, times 0 to 60 s). `beatGrid: { bpm, offset, count }` adds the markers `beat-0`, `beat-1` ... at `offset + index * 60 / bpm` seconds (`bpm` 1 to 400, `offset` default 0, `count` a whole number up to 256). A shot with `endAt` ends at its marker; the marker must lie after the shot start by the shot minimum and maximum. Crucible does not detect beats in an audio file: give it the bpm and offset, or the cue times.

```json
{ "timeline": { "beatGrid": { "bpm": 120, "count": 8 }, "shots": [
  { "name": "wide", "endAt": "beat-2" },
  { "name": "close", "endAt": "beat-4", "camera": { "fov": 30 } }
] } }
```

`set-timeline` edits the section and `null` removes it. A job renders it with `settings.timeline: { start }` (default 0) for kind `image`, `stills` or `video`.
`duration` defaults to the rest of the timeline. The timeline owns the motion clock, so `motion` and `animation` settings are rejected, and the renderer clock reads timeline time.
Imported assets have no timeline.

A frame depends only on its timeline time and keeps no state, so a seek to any time gives the same pixels as that frame inside a video or stills run.
Videos are capped at 60 s and 900 frames, so a 60 s video needs 15 fps or less. `scene_capabilities` jobs reports the caps as `maximumFps` (60) and `maximumFrames` (900), the same constants the job validator uses.

**Audio.** Start the server with `--audio <absolute folder>` and pass `settings.audio: { file, offset }` on a video job.
`file` is a plain name in that folder of letters, digits, `.`, `_` or `-` (up to 64 characters, starting with a letter or digit) ending in a lower-case `.wav`, `.mp3`, `.ogg` or `.flac`, so `Score.WAV` and `my score.wav` are refused (no path, drive or protocol syntax); the file must be a regular file of up to 32 MiB without links.
`offset` starts the sound that many seconds into the file. The sound is resampled to 48 kHz and encoded as AAC.
A job whose file is shorter than the video after its offset fails before rendering. After encoding, the job decodes both streams of the MP4 and reports `metrics.sync`
(`videoSeconds`, `audioSeconds`, `differenceSeconds`); a difference over 50 ms fails the job.
**Music and voice.** `settings.audio: { file, offset, voice: { file, offset }, loudness }` mixes two stems from the same `--audio` folder: `file` is the music, `voice.file` the narration (both lower-case `.wav`, `.mp3`, `.ogg` or `.flac` names as above, `voice.offset` default 0). The job decodes both with ffmpeg to 48 kHz stereo for at most the video length, sets the music 6 dB below the voice and ducks it a further 12 dB while the voice speaks, scales the sum to `loudness` integrated LUFS (-30 to -9, default -14, with a -1 dB true-peak ceiling) and writes one 16-bit `audio-mix.wav` into the job's private folder, which then encodes like any single file (`track` still picks aac or pcm). The mix runs in JavaScript, so the same inputs give the same bytes whatever the ffmpeg build. The measured before and after loudness is in `metrics.audioMix`. The music must still cover the video from its offset; the voice may be shorter (silence follows it). `loudness` without `voice` is refused, and so is a voice with no `file`: for a voice-only track pass the voice as `audio.file`. Without `voice`, `{ file, offset, track }` is encoded exactly as before, with no decoding step.
FFmpeg is the one MP4 path for MCP jobs and `render-media`. `src/mp4-muxer.js` stays a browser-only addon for hosts with no FFmpeg, and `src/audio.js` (realtime spatial audio) is separate from job audio.
The `render-media` script applies the same rule to `--audio`: a sound shorter than the video after its start fails before the first frame instead of cutting the video (the error names the file and what to change; the check allows 10 ms, the precision ffmpeg prints). An offset is sent to ffmpeg as a plain decimal with six places, so `1e-7` counts as `0`. The encoder pads the sound with silence and cuts the file at exactly `frameCount / fps`, so AAC and PCM parts both end with the picture, and `render-media` fails when the finished video has no audio stream or its audio differs from the picture by more than 50 ms. With `--kind stills`, the 8 stills are `frame-0` to `frame-7` (`.png`, or `.jpg` with `--capture jpeg`) in the folder that holds `--output`; the file name part of `--output` is used only for the report, `<output>.json`. For `--kind video`, a height or width derived from the other one is rounded to an even number (`--width 1000` renders 1000x562).

### A scene file as a numbered frame range (#3233)

```sh
npm run render -- --scene file --config scene.json --camera camera.json --kind stills --fps 30 --frames 0-89 --width 1080 --height 1920 --output out/shot.png
```

`--frames FIRST-LAST` (both included, or one number) writes one PNG per frame into the folder that holds `--output`: `frame-0000.png` to `frame-0089.png`, padded to four digits or to the width of the last number, `.jpg` with `--capture jpeg`. Frame `n` is drawn at exactly `n / fps` seconds, so a range split over several runs matches one long run. It needs `--kind stills`, refuses `--start`, `--time` and `--duration` (the range sets the times), takes at most 3600 frames per run, and fails before the first frame when the last frame lies past the end of the camera track. Without `--frames`, `--kind stills` still writes the 8 stills. The report `<output>.json` lists `frames: { first, last, count, millisecondsPerFrame }`.

Motion blur comes from the scene file's `frame`, the same fields as the recipe look:

```json
{ "frame": { "effects": { "motionBlur": { "shutter": 0.1, "objects": 1 } } } }
```

`shutter` (0 to 0.5 seconds) smears camera motion from the `--camera` track, sampled at `time - shutter`. `objects` (0 to 1) also smears each moving part of the GLB's first animation clip, posed at `time - shutter` and at `time`; parts move rigidly, so a skinned part blurs only by its node transform. Frame 0 has nothing before it and is sharp. A scene file without `motionBlur` loads none of this. Two runs of the same range on the same machine give identical PNG hashes (`tests/render-media-frame-range-chrome.test.js`).
ffmpeg only receives the resolved path with `-protocol_whitelist file`; no URL, argument or output path comes from the agent.

### Batch rendering with `--batch` (#3520)

```sh
npm run render -- --batch shots.json --backend gpu
```

`--batch <manifest.json>` renders 1 to 500 shots sequentially inside one Vite server and one Chromium browser, opening and closing a fresh page per shot so WebGL contexts and routes never leak while avoiding per-shot startup overhead.

- **Manifest shape:** either an array of shot objects (`[ { ... }, ... ]`) or `{ "defaults": { ... }, "shots": [ { ... }, ... ] }`. Both kebab-case (`jpeg-quality`) and camelCase (`jpegQuality`) keys are accepted.
- **Defaults precedence:** shared CLI flags (`--backend`, `--preset`, `--width`, `--height`, `--fps`, `--aspect`, `--memory`, `--encoder`, `--capture`, `--jpeg-quality`, `--root`, `--kind`, `--scene`, `--assembly`) are overridden by `manifest.defaults`, which are overridden by each shot. All shots in a batch must share one `--backend` (`gpu` or `cpu`).
- **Per-shot flags:** `--batch` refuses single-shot target flags (`--output`, `--config`, `--camera`, `--asset`, `--time`, `--frames`, `--start`, `--duration`, `--audio`) on the command line. Every shot must specify a distinct `output` path.
- **Output:** each shot writes its media files and `<output>.json` report just like single-shot mode, and the command prints and returns `{ batch: true, totalShots, startupSeconds, elapsedSeconds, shots }`.

**Joining parts.** A film longer than one job (60 s, 900 frames) is rendered as several video jobs. Do not join AAC parts: each carries encoder priming and padding, which leaves a dropout of about 5 ms at every join (issue #389).
Give every part `audio: { file, offset, track: 'pcm' }` (`offset` = the part's start in the sound), which writes lossless audio with no priming. Then copy the video of the parts and lay the sound once:

```
ffmpeg -f concat -safe 0 -i parts.txt -c copy joined.mp4
ffmpeg -i joined.mp4 -map 0:v -map 0:a -c:v copy -c:a aac -b:a 192k film.mp4
```

Or skip the sound in the parts' join and lay the source file instead: `ffmpeg -i joined.mp4 -i score.wav -map 0:v -map 1:a -c:v copy -c:a aac -shortest film.mp4`.

**Encoder.** `settings.encoder` is `cpu` (libx264, default) or `nvenc` (h264_nvenc). A machine without NVENC fails the job with the ffmpeg error and never falls back.

`npm run smoke:film-timeline` proves it through MCP on SwiftShader (`cpu` backend): 9 PNG seeks over 8 stills across three shots and a dip are identical to the byte,
and a click placed on a cut in a WAV lands on the decoded cut frame within a frame. `FILM_SECONDS=60` renders the 60 s case.

## Render passes

`scene_look` draws one of these as a quick check, without a job: see [Channel views](#channel-views-in-scene_look).

`image` and `stills` jobs accept `settings.passes`, a list of `albedo`, `normal`, `emission`, `depth`, `objectId`, `diffuse`, `glossy`, `shadow`, `ao`, `mist`, `position`, `velocity`, `uv`, `transmission`, `volume`, `environment`, `cryptomatte`, `aov`, `roughness`, `metallic`, `lighting` and `wireframe`.
Each frame writes its lit image and then one PNG per pass: `render.png` and `render-<pass>.png` for an image, `frame-N.png` and `frame-N-<pass>.png` for stills.
Passes are raw data at the lit image's size: no tone mapping, grading, bloom, depth of field or antialiasing, so values stay exact at silhouettes.
Only opaque and cutout geometry appears. Liquid, foam and blended parts, the sky and the environment background do not.

| Pass | Pixel value |
| --- | --- |
| `albedo` | Base colour after maps and vertex colour, as stored |
| `normal` | World-space normal after normal maps, `normal * 0.5 + 0.5` |
| `emission` | Emissive colour times strength (an 8-bit pass clamps it at 1, an `exr` float pass keeps the whole value) |
| `depth` | Metres from the camera over 100 m as a 16-bit value, high byte in red and low byte in green. Background is `255, 255, 0` |
| `objectId` | 24-bit ID, low byte in red, then green, then blue. Zero is background |
| `diffuse` | Linear diffuse light (every light, sky and bounce) times exposure, before fog and without emission. Background 0 |
| `glossy` | Linear specular light (each light's lobe and the sky reflection) times exposure, before fog. Background 0 |
| `shadow` | Sun shadow visibility, 1 lit and 0 shadowed. Background 1 |
| `ao` | Ambient occlusion the shader applies (occlusion map, vertex sky visibility, room term). Background 1 |
| `mist` | Fog amount `1 - exp(-distance * fogDensity)`. Background 1 |
| `position` | World-space XYZ in metres (float in `exr`, mapped over `±100 m` into `0..1` in `png` and `png16`). Background 0 |
| `velocity` | Screen-space motion vector `(dx, dy)` in normalized screen coordinates from camera and object motion (signed in `exr`, `vel * 0.5 + 0.5` in `png` and `png16`). Background 0 |
| `uv` | Primary texture coordinate `(U, V)` in red and green (`U, V` channels in `exr`). Background 0 |
| `transmission` | Transmitted light for materials with `transmission > 0`, scaled by `transmissionMap`. Background 0 |
| `volume` | Volumetric / fog scattering contribution along the view ray. Background 0 |
| `environment` | Image-based / sky environment lighting contribution times exposure. Background 0 |
| `cryptomatte` | Deterministic float hash per object in red, per material in green and coverage `1` in blue (`metrics.cryptomatte` holds the `{ objects, materials }` manifest). Background 0 |
| `aov` | Custom material AOV from `material.aov` (`0..1` scalar or RGB) and/or a material graph's `aov` output. Background 0 |
| `roughness` | Roughness after maps, wear and specular antialiasing, as grey. Background 0 |
| `metallic` | Metallic after maps and wear, as grey. Background 0 |
| `lighting` | The `diffuse` light on a white, non-metal surface: lighting only, with no albedo, texture or metal tint. Background 0 |
| `wireframe` | The `diffuse` surface with every polygon edge drawn over it, for reviewing topology; see below. Background light grey |

### Channel views in scene_look

`scene_look` takes `view`: `beauty` (the default, the lit image, unchanged), `albedo`, `normal`, `roughness`, `metallic`, `ao` or `lighting`. Any other name is an error that lists the valid ones.
A view draws the render pass of the same name into the preview PNG, so the values are the linear ones in the table above, and the metadata says which `view` it drew. The exposure findings read the lit frame, so a view leaves them out; labels still draw.
The `lookViews` topic of `scene_capabilities` lists the names.

### Wireframe pass

The wireframe pass shows the topology of the mesh a part really has, without changing its geometry or vertex count. It draws the polygon edges of each part (a recipe mesh's own quads and n-gons, or the welded, quad-joined view of other geometry, the same view `mesh_inspect` reads), so the diagonals that triangulation adds inside a planar quad are never drawn and a quad reads as a quad. Edges hidden behind a surface stay hidden.

| Edge colour | Meaning | `mesh_inspect` problem |
| --- | --- | --- |
| dark | Regular edge: two faces, wound the same way round it | |
| orange | Boundary edge: one face, an open rim | `boundary-edge` |
| red | Non-manifold edge: three or more faces | `non-manifold-edge` |
| cyan | Flipped edge: two faces that run the same way along it, so one normal points the wrong way | `inconsistent-winding` |
| magenta | Edge of a degenerate (zero-area) face | `degenerate-face` |

Fault edges are drawn about twice as wide as regular ones. An edge with several faults shows the most urgent one: non-manifold, then degenerate, then flipped, then boundary.
The job metrics carry `metrics.wireframe`: `edges` (the count of each kind over the drawn parts), `faultyParts` (up to 20 parts, worst first, each with its fault counts so a coloured edge maps to a node name), `faultyPartsOmitted`, `partsOmitted` and `partsSkipped`, and `truncated`.
Output is bounded: a mesh contributes at most 200,000 edges and a frame at most 1,000,000. Fault edges are kept before regular ones, a part past the frame limit is left out and counted in `partsOmitted`, and a part with no polygon view (every triangle collapses) is counted in `partsSkipped`.
The pass is 8-bit like the others, works with `png16` and `exr` and packs into a `multilayer` EXR. It shows rest geometry: skinning and morph targets are not applied to the edges.

#### Use the pass from the library

`import { withWireframe } from '@codepawlhq/crucible/addons/wireframe-pass'` draws the same edges for a renderer you drive yourself: `withWireframe(renderer, renderFrame, options)` runs `renderFrame`, which must draw one `wireframe` pass frame, and returns the report above. The render jobs always use the defaults.

| Option | Default | Effect |
| --- | --- | --- |
| `faults` | `true` | `false` draws boundary, non-manifold, flipped and degenerate edges as regular edges, for a film or a showcase where a model with split edges should not look broken. The report still counts them |
| `color` | `[0.06, 0.07, 0.09]` | Three numbers from 0 to 1: the colour of regular edges, and of every edge when `faults` is `false` |
| `halfWidth` | `0.7` | Half the line width in pixels, above 0 and at most 32, with the same reach as `color` |

The lighting passes hold linear values above 1, so write them as `exr` (a `png` or `png16` file clamps at 1). They add back to the lit image: `diffuse + glossy + emission * exposure` is the radiance before fog, and with an open world the lit image is that radiance mixed toward the fog colour by `mist`, then tone mapped. `tests/lighting-passes.test.js` checks the sum against the beauty frame (mean difference under 1.5 display levels, under 2% of samples off by more than 4). Not covered: unlit parts, the editor floor, parts that a probe or irradiance grid changes after the sky term, and anything the lit image adds after the shader (bloom, grading, depth of field).

`scene_render_result` metrics carry `objectNames`, the part name for ID 1, 2 and so on (the first 1000, with `objectNamesTruncated`), `objectNodes` (`{ "<node id>": [ids] }`: a placed asset with five parts is one node owning five IDs; the first 1000 nodes, with `objectNodesTruncated`), and `depthRangeMetres`.
IDs follow draw order, which groups parts by shared geometry, so read the names list and not node order.
Videos hold the lit image only.

A seek to any frame gives the same pixels: a job samples each frame from its time and keeps no state between frames.
`npm run smoke:render-passes` proves it through MCP: it renders eight stills with every pass, then renders frame 3 again as an image in a different order of seeks and compares the bytes of the lit image and all five passes.

### ID mattes

`settings.mattes` on an `image` or `stills` job writes one gray PNG per entry next to the lit image: `render-matte-<n>.png` (`frame-N-matte-<n>.png` for stills), where `<n>` is the entry's position. A pixel is white where the named part is drawn and black elsewhere.

```json
{ "kind": "image", "width": 1280, "height": 720, "mattes": [{ "object": "hero" }, { "material": "stone" }] }
```

Each entry names exactly one `object` (a part name from `metrics.objectNames`) or one `material` (a name from `metrics.cryptomatte.materials`), up to 8 entries and 120 characters a name. An object matte is read from the exact 24-bit object ID, so a part that other parts overlap still gets its own clean edge. A part with a `blend` material (tree leaves exported as BLEND) is in the ID passes too, drawn as a cutout where its alpha is at least 0.5, so its see-through texels leave the part behind it visible. A material matte is read from the `cryptomatte` pass, whose hash has 255 values: two materials can share one, and then `metrics.mattes[n].sharedWith` lists the other names and the matte holds both. A name the scene does not have fails the job with the list of names it does have.
`metrics.mattes` holds `{ object, partIds, coveragePixels }` or `{ material, sharedWith?, coveragePixels }` for each entry, from the last frame. Mattes are 8-bit PNG: they need `format` png, no `multilayer` and no `renderer`, and they cost about one extra pass each in the job estimate.

### Combining pass pixels

`src/pass-compositing.js` holds the pixel steps that put passes together. They work on plain RGBA8 buffers (top row first, up to 3840x2160) with integer math, so the same input gives the same bytes on every machine, and each throws an error that says which buffer to pass instead.

| Function | Result |
| --- | --- |
| `zCombine({ width, height, colorA, depthA, colorB, depthB })` | Per pixel, the colour and depth of the nearer input; a tie keeps A. Returns `{ color, depth, nearest }`. `depthMetresFromPass` reads a depth pass into the metres these take, and a background pixel reads `Infinity`, so it never wins. |
| `alphaOver({ width, height, foreground, background })` | The foreground over the background, straight alpha in and out, each channel rounded to the nearest byte. |
| `objectIdMatte`, `cryptomatteMatte` | The 0 or 255 masks behind `settings.mattes`, from an object ID pass or from the red (object) or green (material) channel of a Cryptomatte pass. |
| `applyMatteAsAlpha({ width, height, color, mask })` | A colour buffer with the mask as its alpha: the cut-out of a part, ready for `alphaOver`. |

These are library functions for scripts and addons; no MCP tool combines passes yet, and `scene_render_submit` reads no image from disk.

## Output options: transparent, 16-bit PNG, EXR, region and 60 fps

### A transparent frame sequence {since 0.21.0}

A `stills` job with `stillCount: N` (2 to 300) writes N numbered PNGs, `frame-0.png` to `frame-<N-1>.png`, instead of 8 spread over `duration`. Frame i samples the motion clock at `i / fps` seconds from `motion.start` (or the timeline start), the same instants a video of that `fps` would show. `duration` is then `(stillCount - 1) / fps` and is left out. With `transparent: true` each frame is an RGBA PNG, so the sequence composites over other footage. A longer clip is rendered in parts: submit the next job with `motion.start` advanced by `stillCount / fps`. The combined output stays under 128 MiB per job (`scene_capabilities` jobs: `maximumOutputBytes`). Each submit result estimates `outputMiB` and refuses oversized sequences with the frame count that fits. If a rendered sequence still overflows at finalization, the controller keeps its leading complete frames for `scene_render_result`. A square frame fits up to 1440x1440 for stills and video and 2880x2880 for an image job (`scene_capabilities` jobs: `maximumSquareSequenceSide`, `maximumSquareSide`).

Four optional settings, each off by default. A job without them writes the same bytes as before.

| Setting | Meaning |
| --- | --- |
| `transparent: true` | `image` and `stills`: the lit image keeps alpha (a PNG of colour type 6). The sky, the environment background and the automatic ground are not drawn, so give the scene its own ground or a `shadowCatcher` node (see `renderFlags` in `scene_capabilities`). Volume fog is refused. Passes ignore it. |
| `format` | `image` and `stills`: `png` (8-bit, default), `png16`, `exr`, or lossy `jpeg` or `webp` {since 0.27.0}. The lit image is drawn into a half-float target and read back, so the file holds the same graded display colour as the 8-bit PNG (within one 8-bit step) with 16-bit steps. |
| `multilayer: true` | With `format: "exr"` and `passes`: writes one OpenEXR file per frame (`render.exr` or `frame-N.exr`) containing `Combined.R/G/B(/A)` and `<pass>.<channel>` for every requested pass (`depth.Z`, `objectId.id`, `position.X/Y/Z`, `velocity.X/Y`, `uv.U/V`, `<pass>.R/G/B`). |
| `region: { x, y, width, height }` | Pixels from the top left, each side at least 16. The frame is rendered whole and the crop is kept, so the look is the same as the full frame. Works for `image`, `stills` and `video` (a video region has even sides). Not with `renderer`. |
| `fps` | Up to 60 for video, within the 900 frame limit. |
| `imageQuality` | Needs `format` `jpeg` or `webp`: an integer from 1 to 100 (default 90) {since 0.27.0}. |

`format: "jpeg"` and `format: "webp"` {since 0.27.0} write `render.jpg` or `render.webp` (`frame-N.jpg` or `frame-N.webp` for stills), 8-bit sRGB, encoded by the browser from the same frame as the PNG, so they need no extra dependency. They are small files to share, not data: they carry the lit image only and refuse `transparent` (neither has alpha here), `passes`, `mattes`, `multilayer`, `renderer` and video, with an error that names the format to use instead. The frame size is checked from the file header, like a PNG. A 192x108 gradient frame decoded 45.9 dB (JPEG) and 44.2 dB (WebP) PSNR from the PNG at the default quality.

`png16` writes `render.png` (RGB, or RGBA with `transparent`; alpha is straight) and one PNG per pass. A depth pass is a 16-bit gray PNG holding the raw step 0 to 65535 over 100 m, an `objectId` pass is a 16-bit gray PNG of the ID (a scene with more than 65535 objects fails: use `exr`), and `albedo`, `normal` and `emission` are 16-bit RGB with the same values as the 8-bit pass.
`exr` writes `render.exr` (half-float R, G, B and A when transparent; alpha stays premultiplied) and `render-<pass>.exr`. `depth` is one float32 channel `Z` in metres (the far limit, 100, is background), `objectId` one float32 channel `id` (0 is background), and `albedo`, `normal` and `emission` are half-float RGB. Files use ZIP compression and open in Blender, Nuke and OpenEXR tools.
Passes in these formats are drawn into half-float targets, so albedo, normal and emission carry half-float precision, not the 8 bits of the default passes.
Every screenshot frame is clipped to the requested size, and an image or still whose PNG comes back at another size fails with both sizes in the message instead of returning a cropped picture (#3120). The page keeps its canvas at the frame size in pixels rather than at the window size, so a window shorter than the frame (seen on macOS) cannot squeeze the picture into the top rows while it is captured (#3761).

H.264 has no alpha, so `transparent` is refused for video, and `format` there takes only `mp4`, `webm` or `gif`. 16-bit and EXR output need `EXT_color_buffer_float`; without it the job fails with a message that says to use `png`.
A `png16` or `exr` frame is up to four times the 8-bit frame limit (48 MiB). A region with the browser H.264 encoder (`encoder: "nvenc"`) uses screenshot frames instead.

## Icons

`kind: "icons"` renders a set of GLBs as matching transparent square icons in one job, for inventories, asset browsers and docs. It is a job kind of `scene_render_submit`, so status, result and release work as for any job. The scene you submit it with is not drawn (any open scene will do, for instance an empty one).

```json
{ "kind": "icons", "items": ["sword.glb", "chest.glb", "coin.glb"], "size": 256, "style": "toon", "scale": "relative" }
```

| Field | Meaning |
| --- | --- |
| `items` | 1 to 256 catalog GLB names (as `scene_asset_catalog` lists them, inside `--assets` or `--packs`) or 64 character asset ids. Names are pinned to their asset id at submit. No paths outside the catalog and no URLs. |
| `size` | 64, 128, 256 (default) or 512 pixels per icon side. The atlas side is at most 4096 px, so 512 takes up to 64 single-angle items. |
| `style` | `clean` (default, the shaded render), `toon` (outlines and three light bands, from [line art](line-art.md)) or `sketch` (ink outline, pencil hatching that follows the light, paper fill; see below). |
| `viewpoint` | `"three-quarter"` (default: azimuth 35, elevation 25 degrees) or `{ azimuth, elevation }` in degrees, from the front of the model (+Z in glTF). |
| `scale` | `fit` (default): every item fills its icon. `relative`: one view height for the set, so the largest item fills its icon and a sword stays smaller than a chest. |
| `padding` | The empty border as a fraction of the icon side, 0.02 to 0.4 (default 0.08), the same for every item. |
| `angles` | 1 (default), 4 or 8: a turnaround per item, with that many views spaced evenly round the model starting at the viewpoint azimuth. The atlas gets one row per item and one column per angle. Items times `angles` is at most 256 and `angles` times `size` at most 4096. Each item keeps one view height across its views (under `relative`, the whole set shares one). |
| `breakdown` | `true` (sketch only): per item, a strip of four steps (shaded, outline, hatching, final) drawn from the camera of the item's first view. |
| `seed` | 0 to 65535 (sketch only, default 0): the line wobble. The same items, settings and seed give the same bytes. |
| `sketch` | `{ inkColor, paperColor, hatchDensity, jitter }` (sketch only): ink `#rrggbb` (default `#2b2a33`), paper `#rrggbb` (`#f4ecd8`), hatch density 0.5 to 2 (1) and line jitter 0 to 1 (0.35). |

The camera is orthographic, so an item's size does not depend on its distance, and the light is a fixed three-point rig that turns with the view, so every icon is lit from the same side. There is no ground and no sky: the background is transparent (a sketch icon is filled with its paper colour where the model is).

Framing fits the silhouette, not the bounding sphere. The job draws the item once from a bounding sphere, measures the alpha box of what was drawn and moves the camera until that box is centred and spans the icon minus its padding (up to four draws per item). A thin or flat item such as a sword or a coin therefore fills its icon instead of drawing small. An item that draws nothing, or cannot be framed in four draws, fails the job and names the item.

### The sketch style

Sketch is a [user pass](user-passes.md) on the shaded frame, so it has the same scene, camera and framing as the other styles. It inks the outline from the silhouette, the depth steps and the creases, hatches the shadow with pencil lines in three directions chosen by how dark the light is, and fills the model with paper. Hatch spacing is laid out in whole pixels (3 px at 64, growing with the icon) so the lines do not beat against the pixel grid. A test renders a model at 64 px and checks that the sketch stays a line pattern: the outline is inked along at least 95 percent of the silhouette, and in the hatched band at least 80 percent of the pixels are clearly paper or ink, not grey, with a contrast of at least 0.7 of the ink to paper range. [Icon sheets](https://github.com/codepawl/crucible/blob/main/docs/learn/icon-sheets.md) (the docs guide page) shows the three styles and a breakdown.

Output, all in the job's folder: `icon-0.png` to `icon-<n-1>.png` (one per frame, items first and then angles), `breakdown-<item>.png` (one strip per item, with `breakdown`), `atlas.png` (a near square grid, row by row, transparent where unused) and `icons.json`:

```json
{ "version": 1, "size": 256, "style": "toon", "scale": "relative", "padding": 0.08, "viewpoint": { "azimuth": 35, "elevation": 25 },
  "atlas": { "file": "atlas.png", "width": 512, "height": 512, "columns": 2, "rows": 2 },
  "icons": [{ "name": "sword", "file": "icon-0.png", "source": "sword.glb", "asset": "<id>", "item": 0, "turn": 0, "angle": 35, "breakdown": "breakdown-0.png",
    "rect": { "x": 0, "y": 0, "width": 256, "height": 256 }, "bounds": { "x": 70, "y": 21, "width": 116, "height": 214 }, "viewHeight": 2.1 }] }
```

A sketch job adds `angles`, `seed` and `sketch` at the top level. `item` is the item's index, `turn` the view's index and `angle` its azimuth in degrees; `breakdown` names the item's strip and appears on its first view only. `rect` is the icon's cell in the atlas, `bounds` the box of its pixels inside the icon, and `viewHeight` the metres the icon's height spans. The JSON is plain, so Godot, Unity, Phaser and web code read it without a converter. The same items and settings give byte-identical files on the `cpu` backend.

Not in this release: HDRI lighting, `background` and `outline` (issue #2031; each is refused by name), and scene node ids as items. The job's deadline grows with the frame count: about 4 s per frame (twice when the scale is shared across views) and 6 s per breakdown strip. `scene_capabilities` topic `jobs` lists the limits under `icons`. `node scripts/smoke-icons.mjs --assets <folder> --out <folder> --style toon` renders a folder of GLBs and checks every icon's frame.

## Controller API

This module provides persistent job records around a trusted render callback.
It does not launch a browser, sample animation, encode video, or register MCP tools.
The runtime integration owns those operations.

The controller accepts one active job and rejects additional submissions until that job settles.
It copies the recipe, clip metadata, settings, and asset Buffer before asynchronous admission begins.
Asset recipes must bind their copied bytes through the recipe's SHA-256 `assetId`.
The controller never modifies the source scene or its revision.

## API

```js
// scripts/agent-render-jobs.mjs in a checkout of the repository; the npm package does not ship it.
const { createAgentRenderJobs } = await import(pathToRepositoryScript);

const jobs = await createAgentRenderJobs({
  root: absoluteJobDirectory,
  run: async ({ jobId, directory, snapshot, settings, signal, progress }) => {
    // The runner writes render.mp4.partial inside directory.
    // It checks signal and stops its owned browser and encoder on abort.
    await progress({ frames: settings.frameCount, maximumPendingFrames: 1 });
    return {
      artifacts: [{
        temporary: 'render.mp4.partial',
        filename: 'render.mp4',
        mimeType: 'video/mp4',
      }],
      metrics: { maximumPendingFrames: 1 },
    };
  },
});

const submitted = await jobs.submit({
  sourceRevision: 7,
  snapshot: {
    recipe: canonicalRecipe,
    assetBytes: immutableAssetBuffer,
    clips: [{ duration: 5 }],
  },
  settings: {
    kind: 'video', width: 640, height: 360,
    fps: 24, duration: 3,
    animation: { clip: 0, start: 1 },
    rendererTime: { start: 0, rate: 1 },
  },
});

const status = jobs.status(submitted.jobId);
const acknowledgement = jobs.cancel(submitted.jobId);
await jobs.close();
```

| Method | Result |
| --- | --- |
| `submit(input)` | Promise of a queued job record after snapshot persistence |
| `status(jobId)` | Detached current record |
| `list()` | Detached retained records, including recovered jobs |
| `cancel(jobId)` | Immediate record with `cancelling`, or an existing terminal state |
| `result(jobId)` | Completed artifact metadata and metrics (plus kept leading frames on a partial budget failure) without arbitrary paths |
| `release(jobId)` | Promise of release confirmation for a settled terminal job |
| `close()` | Promise that aborts work, waits for settlement, and releases store ownership |

`settings.frameCount` contains 1 for images, 8 for stills (or `settings.stillCount`, see below), or `ceil(duration * fps)` for video.
The defaults are 24 fps and one second.
Images sample `animation.start` without requiring the default duration to fit the clip.
Stills and videos require the entire requested animation range to fit the selected clip.
A scene with no clips rejects `settings.animation` with an error that says so; drop `animation` or add a clip first.
A scene recipe that places clips (`asset.clip`) counts as having them, one per placement in placement order, each as long as it needs to play once (its `start` plus its length at its `speed`). They play on scene time, the clock of `motion`, so no motion track is needed: `settings.animation { clip, start }` is the same as `settings.motion { start }`, and sending both is an error. A video or stills job with one of them and no `duration` runs as long as the longest placed clip, counted from `start`. A clip loops or holds on its own `asset.clip.loop`, so the render may run longer than one pass.
Renderer time defaults to `{ start: 0, rate: 1 }` and remains separate from animation sampling.

`progress(update)` accepts monotonic `frames` and a `maximumPendingFrames` value of zero or one.
It returns a Promise for the corresponding status write.
Runner metrics must contain finite JSON within 64 KiB.

## Runner ownership

| Kind | Required output names | MIME type |
| --- | --- | --- |
| `image` | `render.png.partial` | `image/png` |
| `stills` | `frame-0.png.partial` through `frame-7.png.partial` (through `frame-<stillCount - 1>` with `settings.stillCount`) | `image/png` |
| `video` | `render.mp4.partial` (`render.webm.partial` or `render.gif.partial` with `settings.format`) | `video/mp4` (`video/webm`, `image/gif`) |

The runner returns every required artifact with its temporary filename, final filename, and MIME type.
Final filenames omit `.partial`.
The controller checks names, regular-file ownership, byte limits, and SHA-256 hashes before publication.
It hashes through a stream rather than loading the complete video into memory.
It renames outputs only after callback success and cancellation checks.
The completed result becomes visible after its status record persists.

The runner must enforce capture memory limits, frame byte limits, and encoder backpressure during execution.
The controller checks PNG artifact sizes and completed MP4 sizes.
It cannot measure transient video frame buffers or prevent an arbitrary callback from writing excess bytes before returning.
The runner must write only the documented partial files inside its assigned directory.

## States and cancellation

Normal execution follows `queued`, `running`, `finalizing`, and `completed`.
Cancellation follows `cancelling` and `cancelled` after the callback settles.
Deadline expiration aborts the callback and ends with `failed` after settlement.
Callback errors and output validation failures also produce `failed`.
Unfinished records from an earlier process become `interrupted` during recovery.
Recovery does not restart rendering.

`cancel()` aborts the signal immediately and does not wait behind rendering or disk persistence.
The runner must interrupt capture, encoder drain, and encoder finalization waits when aborted.
`close()` waits at most five seconds for a cancelled callback to settle.
If the callback remains active, `close()` rejects and keeps the store locked.
A later `close()` can release the lock after the callback settles.
An in-process controller cannot force an arbitrary callback to stop.

## Persistence and limits

The root must be an explicit absolute directory.
A store marker and exclusive process lock distinguish owned job storage from foreign files.
Each UUID directory contains an ownership marker, JSON snapshot, status record, and optional `asset.glb`.

Admission writes those files in a reserved `.pending-<storeId>-<jobId>` directory before renaming it to the published UUID.
No active job exists until that rename succeeds.
Interrupted or failed admissions remain quarantined, count toward the byte budget, and do not become jobs.
Reopening preserves their files, including malformed JSON and foreign regular files, so older completed results remain accessible.
Only verified empty pending directories are removed automatically.

The controller rejects links, file aliases, unknown filenames, foreign directories, and persisted path traversal.
It verifies completed artifact hashes when reopening a store.
It removes files individually during release, without recursive deletion.

A program that polls `status.json` can hold it open, and on Windows that blocks the rename that replaces it. The controller retries that rename for under a second on `EPERM`, `EBUSY` and `EACCES`. If the file stays held, the last good `status.json` stays on disk, a `CRUCIBLE_STATUS_BLOCKED` process warning is emitted and the job carries on. `scene_render_status` answers from memory, so prefer it to reading the file.

The lock protects cooperating controller processes.
The filesystem must remain private to the owner while jobs run.
It does not isolate an arbitrary callback or hostile concurrent filesystem writer.

Malformed published job records require repair before the controller can reopen the store.
Quarantined admissions need explicit inspection and cleanup to reclaim their space.
Their directories must contain regular files without links or aliases. Other entry types require repair.

A client that closes the connection waits about two seconds before it kills the server, and a killed server leaves `store.lock` behind.
The next controller takes over a lock when the file is well formed and its process ID belongs to no running process. Only one process can take over a given dead lock: it first creates a claim file `store.lock.claim-<token>`, re-reads the lock under that claim, and removes the lock only if it still holds the dead token, then creates its own. Locks and claims are written to a temporary file and linked into place, so they never exist empty or half written; a lock that still does not parse is treated as owned by a live starter. If the lock changed under the claim, the start begins again once. A process killed while it holds a claim leaves the claim behind, which blocks the takeover of that one lock; the next start names the exact `store.lock.claim-<token>` file to delete, and does the same for a claim it cannot read.
A lock whose process is alive, or a file that is not a recognized lock, is still refused. The operating system can hand a dead owner's process ID to an unrelated process; that lock looks alive and stays until a person confirms nothing owns the dedicated private store and removes `store.lock`.

A render or review job fails when its Node RSS passes 512 MiB or its browser heap passes 256 MiB. After each frame the browser heap is read, and when it is over the limit it is garbage collected and read again, so only memory the page still holds counts. A physics bake leaves tens of MiB of garbage after its first frame; a real leak survives the collection and still stops the job. The `peakBrowserHeap` metric is read before that collection, so it includes garbage: one 200k triangle GLB read about 770 bytes per triangle there while the page held about 25 bytes per triangle after a collection. The flush-face search no longer builds an object per triangle, which cut that peak to about 350 bytes per triangle with the default ranking and about 145 with `resolveCoplanar: false` (#1343); `node scripts/measure-glb-heap.mjs` reproduces the numbers.

| Budget | Default |
| --- | --- |
| Retained records | 32 |
| Total store bytes | 512 MiB |
| Combined output bytes per job | 128 MiB |
| PNG artifact bytes | 12 MiB each (a 1920x1080 frame; the limit grows with the pixels above that, 48 MiB at 3840x2160); 48 MiB each for `png16` and `exr` |
| Snapshot JSON | 1 MiB |
| Asset bytes | 64 MiB |
| Dimensions | An `image` job: 64 to 3840 pixels each, at most 3840x2160 pixels in all (2880x1620 fits). `stills` and `video`: 64 to 1920 each, at most 1920x1080 in all (1080x1920 fits). A frame of any size that `--memory` cannot hold fails with the size asked for, the size the budget left and the `--memory` it needs, never shrunk (a textured 1080p scene can need more than the default 192); `--memory` tops out at half of the machine's RAM, at most 4096 MiB (measured: 2880x1620 of a plain scene asks for `--memory 373` on the GPU backend; textures add to that) |
| Video frame rate | 1 to 60 fps |
| Duration | 0.1 to 60 seconds |
| Maximum video frames | 900 |
| Still frames | 8, or 2 to 300 with `settings.stillCount` |
| Job elapsed deadline | 60 seconds plus 2 seconds per frame, multiplied for frames larger than 1024x576 (360 frames at 1024x576 get 13 minutes), never more than 30 minutes; a video that has finished frames is held to 1.5 times its measured time per frame for all its frames instead when that is longer, so a heavy scene is not cut off at the 2 second guess; it counts render time only and starts once the job has its turn and the scene page is handed over |
| Job queue wait | Five minutes behind other calls and the page handoff, counted apart from the elapsed deadline; the failure says "queue wait deadline" |
| Video encoder drain and finalization | 30 seconds each |
| Close settlement deadline | Five seconds |

Handing the scene page to a job, or to a review, and bringing it back each get four times the ordinary 30 second call limit, 120 seconds, because a job that ran out of time usually shared the GPU with another process.
A job that passes its elapsed deadline fails alone, and the failure says how many frames it finished and about how many seconds a frame took, so a shorter clip can be sized from it. Retry it once the card is free. If the scene page still does not come back within 120 seconds, the runtime is `failed`, and calls on the lost scene say so. The next `scene_create` starts a fresh runtime (a new browser, no scenes carried over) and the call after it works as usual; no server restart is needed.
Other calls (`scene_inspect`, `scene_apply`) queue behind that handoff, so after a deadline failure they can wait up to 120 seconds, and the job stays `cancelling` for that long.
The first server started with a `--jobs` folder owns it. A second server given the same folder while the first runs keeps its jobs in the first free slot under `<jobs>/servers/` (`servers/1` to `servers/8`), and `scene_render_result` returns paths in that slot. A slot whose server stopped is taken over with its jobs on the next start. Only when the folder and all eight slots are owned by live servers does `scene_render_submit` fail, and the error names another `--jobs` folder to pass. A half-written `store.lock` is not treated as a live owner: the server fails and names the file to delete, so the jobs in the folder are never left behind for a slot.

A slot server that closes with no job left removes its slot, and `servers/` once it is empty. A slot that still holds jobs stays, and while it does, the folder breaks a downgrade: crucible-mcp 0.28.0 and older calls `servers` a foreign entry and refuses the whole folder. Release those jobs, or delete `servers/`, before you start an older server on it, and run the same version on every server that shares the folder.

The controller rejects odd MP4 dimensions.
Admission reserves the job's own estimated output (frames, pixels, passes and mattes, with a margin, never more than the output budget) plus snapshot and metadata space.
The optional `limits` object can reduce controller budgets for bounded tests.
It cannot increase production limits.
Partial files count toward the store budget and remain until explicit release.
Each submit needs room for its snapshot and an output reservation sized to that job: a single image holds a few MiB, a 72 frame 1080x1080 stills job about 93 MiB, and nothing holds more than the 128 MiB output budget. When the store is too full, the controller first releases completed jobs whose `scene_render_result` was already read, oldest first, and stops as soon as the new job fits; the files of a released job are gone, so copy outputs you keep before you submit the next job. A job whose result was never read is never released this way. If the job still does not fit, the error says how many MiB it needs and how many are free, and names the three largest finished jobs by id and size to read with `scene_render_result` and free with `scene_render_release`. A job read before a server restart counts as unread again. A job may write more than it reserved, up to the output budget, while the store has room; after each frame past its reservation the job stops with a failed state when one more frame would not fit beside the other jobs, so the store never grows past its total budget.

## Linux GPU box

Start the server with `--backend gpu` and a Chrome that runs on the GPU through Vulkan. A small wrapper does it: `exec google-chrome --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --no-sandbox "$@"`, passed as `--browser <wrapper>`. `scene_look` should report an `ANGLE (NVIDIA, Vulkan ...)` renderer; a `llvmpipe` or SwiftShader name means the container has no NVIDIA Vulkan driver and renders on the CPU.

## CPU checks

1. Run `node --test tests/agent-render-jobs.test.js`.

The tests use actual temporary files and controlled callbacks.
They cover snapshots, persistence, hashes, cancellation, deadlines, restart recovery, quotas, path rejection, and file aliases.
The tests do not run browsers, ffmpeg, or GPU rendering.

A recipe whose only moving content is `physics`, `cloth` or `particles` takes the same `motion` setting, and plays from `motion.start` 0 when the job leaves it out (unless the job is longer than the bake, which then holds the first pose): the job plays the bake on the motion clock, with no authored motion and no `bake-motion` step (so the 32 node cap does not apply). A video without `duration` runs as long as the bake, counted from `motion.start`, and a longer one is rejected. A recipe with nothing that moves fails with an error that lists authored motion, physics, cloth, particles, placed clips and map sequences as the accepted sources.

The camera does not move with the bake. A recipe `camera` (`eye`, `target`, lens) is the same on every frame of a physics, cloth or particle film, so shards flying out of frame do not pull the view. Nothing frames the scene by its bounds: only an authored `camera` motion track or a timeline shot changes the camera. Set `camera.eye` and `camera.target` for a locked shot; left out, the default camera is used, also locked. `tests/physics-film.test.js` checks that a static marker stays on the same pixels from the first frame to the last.

Diagnostics carry `id`, `severity`, `message`, `where` and `fix` beside `kind` and `target` ([finding contract](finding-contract.md)).
