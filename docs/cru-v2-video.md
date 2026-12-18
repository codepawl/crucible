# Multi-shot .cru v2 video

`sampleCruVideo(recipe, time)` returns what a frame at `time` shows: the active shot, its camera, look and visible nodes, the transition mix and an `opacityMultiplier` for fades. `validateCruVideo(recipe)` checks the shots first.

```js
import { sampleCruVideo, validateCruVideo } from '@codepawlhq/crucible/addons/cru-v2-video';

const { ok, problems } = validateCruVideo(recipe);
const frame = sampleCruVideo(recipe, 4.2);
```

## Transitions

A shot after the first one may set `transition` (`cut`, `crossfade` or `dip`) and `transitionDuration` in seconds (default `0.25`). The duration is kept under 48 percent of the shot it starts, so a transition never swallows its shot.

## Dip through black

A `dip` is a fade out and a fade in around the cut, and `opacityMultiplier` is the brightness of the frame:

- The outgoing shot fades to black over the last half of the window.
- The incoming shot fades up from black over the first half of the window.
- The frame is black at the cut.

With `transitionDuration: 0.5` on shot 2, which starts at 2 s, the frame is full at 1.75 s, half at 1.875 s, black at 2.0 s, half again at 2.125 s and full at 2.25 s. A `crossfade` and a `cut` leave the brightness at 1 on both sides of the boundary.

When the window is longer than the outgoing shot, the fade out is clamped to that shot: it starts at the first frame of the shot instead of before it, and the fade out stays as long as the shot allows.
