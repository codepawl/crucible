# Canvas2D overlays

Titles, captions, pin callouts and media frames drawn over a video frame, laid out by one function and painted by another. `evaluateOverlayLayers` turns the overlays of a shot into boxes at a given time, `auditOverlayLayout` flags overlaps and layers outside the safe margin, and `paintOverlayFrame` draws the result on a 2D context.

```js
import { evaluateOverlayLayers, paintOverlayShot } from '@codepawlhq/crucible/addons/canvas2d-overlay';

const shot = {
  overlays: [
    { id: 'title', type: 'title', text: 'Pump housing', subtitle: 'Cast aluminium', start: 0, end: 3 },
    { id: 'pin', type: 'callout', point3d: [0, 0.4, 0], text: 'Inlet', color: '#6aa9ff', start: 1, end: 3 },
    { id: 'clip', type: 'frame2d', slotId: 'demo', fit: 'contain', start: 0.5, end: 3 },
  ],
};
paintOverlayShot(context, shot, 1.2, { width: 1280, height: 720, camera, mediaLookup: slotId => videoElements[slotId] });
```

## Text in its box

Text is centred on the height of the capitals, not on the line box. The painter measures `H` once per font, puts the capitals of the first line as far from the top of the box as the capitals of the last line sit from the bottom, and uses `0.72` of the font size when the context cannot measure glyph bounds. Letters with descenders such as `Gyp` hang below that baseline and stay inside the box, and the box size and position do not change.

## Media frames

`frame2d` draws the media of its `slotId` (from `mediaLookup`) inside a device frame. `fit` decides how the media meets the frame, with the same meaning as CSS `object-fit`:

- `cover` (the default) fills the frame and crops the overflow from the centre. Media is never stretched.
- `contain` shows the whole media and leaves bars on the short side.

An empty slot shows `placeholderTitle` and `placeholderHint` as one pair centred the same way in the dashed drop area, below the bar of a `browser` bezel.

Any other value throws and names the allowed ones. Before the media reports a size (a video that has not loaded its first frame), it is drawn to fill the frame. `fitMediaRects(media, box, fit)` returns the source and destination rectangles for a custom painter, or `null` when the size is unknown.

Before this option `frame2d` stretched the media to the frame, so a clip that is not the frame's shape now looks cropped. Set `fit: 'contain'` to keep the old whole-picture view without the stretch.

## Timeline overlays

The film timeline (`shot.overlays`, `docs/agent-render-jobs.md`) is the one spec for MCP and render jobs: `type`, `text`, `start`, `duration`, `fadeIn`, `fadeOut`, `placement` or `position`, `style` and, for a callout, `target` and `lineColor`, with sizes as fractions of the frame height. `evaluateOverlayLayers` reads those layers (each with a sampled `opacity`) next to the earlier format above, and takes `projectTarget(target)` to place a callout on a node. `auditOverlayLayout` findings follow the finding contract (`id`, `severity`, `message`, `where`, `fix`) and add `text-out-of-frame` (error) and `text-too-small` (warning, under 14 px); the old `code` fields stay. Older `cru-v2-video` recipes can still use `end`, `point3d`, `anchor` or a style name. The shared check reads `start`, `target` and a time window ending at `end`. It clamps that window to the shot and ignores the other fields.

## Callout colour

A `callout` takes an optional `color`, any CSS colour string, for its line, dot and box edge. It defaults to the house orange `#fc9132`. An empty or non-string value throws.

## Text measurement

Boxes and line breaks follow the width of the text in pixels.

- With a 2D context, the layout measures the real glyphs of the font. `paintOverlayShot(context, shot, time, options)` does this on its own, and `evaluateOverlayLayers` does it when you pass `context`. Pass `fontFamily` when the painter does not use the default Inter stack.
- Pass `measureText(text, fontPx, weight)` instead to measure with something else. `createContextTextMeasurer(context, fontFamily)` builds one from a context.
- With neither, such as an agent checking a layout in Node, there are no glyph metrics, so the width is estimated from the character count (`0.52` of the font size per character for titles and captions, `0.56` for callouts). The estimate wraps the same way, by pixel width, so only the width source differs. Expect the line breaks to move a little when the real font is measured.
