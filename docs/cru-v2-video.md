# Multi-shot .cru v2 video

`sampleCruVideo(recipe, time)` returns what a frame at `time` shows: the active shot, its camera, look and visible nodes, the transition mix and an `opacityMultiplier` for fades. `validateCruVideo(recipe)` checks the shots first.

```js
import { sampleCruVideo, validateCruVideo } from '@codepawlhq/crucible/addons/cru-v2-video';

const { ok, problems } = validateCruVideo(recipe);
const frame = sampleCruVideo(recipe, 4.2);
```

## Transitions

The shot list, transitions, `aspect` and dip timing are the shared film timeline standard (`src/film-timeline.js`, documented in `docs/agent-render-jobs.md`): this module validates and samples through `normalizeFilmTimeline`. A shot has no transition unless it sets `transition` (`"cut"`, `"dip"`, `"crossfade"` or `{ kind, duration, easing, color }`, default 0.5 s). A transition that does not fit its shots is an error, not clamped. Per-shot `mode` and `stageOverride` (look preset, background, exposure, hidden nodes) are part of the shared standard too: `sampleFilmTimeline` resolves them into `stage`, and `sampleCruVideo` adds that `stage` to its sample and keeps returning `mode`, `environment`, `background`, `exposure` and `hiddenNodes` as Studio always read them from the shot. A `.cru` file keeps its old leniency: validation reads a copy that drops an unknown look, a bad colour or an unusable node id, clamps the exposure and leaves out `nodeOverrides`, which nothing draws and the standard refuses. `overlays` (titles, captions, callouts) are checked strictly by the shared standard for MCP and render-job timelines (`docs/agent-render-jobs.md`). A `.cru` recipe is never refused for its overlays, as before that standard existed: validation reads a lenient copy of each overlay (control characters to spaces, text cut to the limit, empty text to a space, the window moved inside the shot as its markers resolve it, at most 8 per shot) and leaves out an entry the shared schema cannot express. The painter always reads the overlays as written. A Studio `frame2d` media overlay stays here.

## Your own shot data

An app that stores its own data on a shot (a display label, a media slot, its own transition timing) keeps it in the shot's `app` object:

```json
{ "name": "opening", "duration": 2, "app": { "label": "Opening", "mediaSlot": "hero" } }
```

`validateCruVideo` and `sampleCruVideo` leave `app` out of the shared check, and `sample.shot` returns the shot as written, `app` included. Any other field the standard does not know still fails, so a typo such as `duratoin` throws `Shot 0 has unsupported field "duratoin"`, followed by the accepted fields and a pointer to `app`. An `app` that is not an object is a validation problem. MCP and render-job timelines go through `normalizeFilmTimeline` directly and take no `app` field.

## Dip through black

A `dip` is a fade out and a fade in around the cut, and `opacityMultiplier` is the brightness of the frame:

- The outgoing shot fades to black over the last half of the window.
- The incoming shot fades up from black over the first half of the window.
- The frame is black at the cut.

With `transition: { "kind": "dip", "duration": 0.5 }` on shot 2, which starts at 2 s, the frame is full at 1.75 s, half at 1.875 s, black at 2.0 s, half again at 2.125 s and full at 2.25 s. A `crossfade` and a `cut` leave the brightness at 1 on both sides of the boundary. During a crossfade the sample carries `blend` (the live outgoing shot with its camera and `mix`) and `camera` is the incoming shot's.

A window longer than twice either neighbouring shot is refused.
