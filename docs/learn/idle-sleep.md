# Idle sleep and pausing

When a 3D embed is still, off screen or in a background tab, drawing 60 frames a second wastes battery and GPU time. Crucible separates **sleeping when idle** (`isIdle` + `wake()`) from **pausing when hidden or off screen**.

## Sleep on idle in `<crucible-scene>`

Embeds pause on visibility and viewport intersection automatically, drawing at zero GPU load when offscreen or static. See [The `<crucible-scene>` element](#crucible-scene-element) below.

## Visibility and offscreen pausing

| Option | Default | Behaviour |
| --- | --- | --- |
| `idleSleep` | `true` | Stops scheduling frames when `isIdle(context)` returns `true` until `runtime.wake()` is called. Pass `false` to keep drawing every frame. |
| `pauseWhenHidden` | `true` | Pauses the loop when `document.hidden` is `true` and resumes when the tab becomes visible again. |
| `pauseWhenOffscreen` | `true` | With `element` passed, uses `IntersectionObserver` to pause while the canvas is scrolled outside the viewport. |

## Built-in sleep in <crucible-scene>

If you embed a packed scene with [the <crucible-scene> element](#crucible-scene-element), idle sleep is built in: the element renders one frame when loaded, attaches scroll listeners only while intersecting the viewport, and requests frames only on resize or while `scroll`, `hover-tilt` or `view` is moving the camera.
