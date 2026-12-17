# Effects and feedback: retro look, asking the person

<!-- skill-navigation:start -->
This is the [effects and feedback](#effects-and-feedback-retro-look-asking-the-person) reference. Read the section for the task:
[Retro look](#retro-look), [Ask the person with pins and lasso](#ask-the-person-with-pins-and-lasso)
or [Review page for a phone](#review-page-for-a-phone). Field ranges are always in `scene_capabilities`.
<!-- skill-navigation:end -->

Calls follow the conventions in `look.md`. `tests/skill-examples.test.js` applies every `operations` block, so they stay valid.

## Retro look

`retro` on a material gives the PlayStation 1 look in raster renders: `vertexSnap: [width, height]` (whole numbers 16 to 4096) snaps
vertices to a screen grid so they jitter with the camera, and `affineUV: true` makes textures swim on large triangles. Set either or both.
Shadows come from the unsnapped mesh. The topic is `materialRetro`.

```json
{ "expectedRevision": 2, "operations": [
  { "type": "set-material", "id": "paint", "retro": { "vertexSnap": [160, 120], "affineUV": true } }
] }
```

Clear `retro` on a material with `null`:

```json
{ "expectedRevision": 3, "operations": [
  { "type": "set-material", "id": "paint", "retro": null }
] }
```


## Ask the person with pins and lasso

`scene_ask_user` is for a change the person cannot put in words ("warmer here", "this bit"), not for facts you can inspect. It
opens the current view in their browser (in an MCP Apps host, inline in the chat, answering `outcome: "pending"` at once). They
pin up to 16 points with a note each. A mark returns `partId`, `point`, `normal`, `note`, `distance`, `material` and `view.camera`.

- A pin or lasso carrying `materialSharedWith` (part IDs, at most 8; `materialSharedWithMore` counts the rest) means other parts use
  that material, so changing it changes them too. Give the part its own material first, then edit that one:

```json
{ "expectedRevision": 4, "operations": [
  { "type": "add-material", "material": { "id": "paint-warm", "color": [0.4, 0.6, 0.8] } },
  { "type": "set-node", "id": "lid", "material": "paint-warm" },
  { "type": "set-material", "id": "paint-warm", "color": [0.8, 0.55, 0.4] }
] }
```

- A mark with `kind: "lasso"` is an outline: apply the note to every entry of its `parts` (`partId`, `coverage`, `material`, most
  covered first). A part with `edge: true` (coverage under 0.15) only grazes the outline: skip it when the note does not fit.
  Only the browser view makes lassos; the inline chat view and the review page take pins only.
- `outcome` `cancelled` or `timeout` returns no marks: ask in plain text. Edits made while they mark change `revision`; the result warns.
- For a film scene, pass `motionTime` (0 to 3600 s): the view is seeked to that moment before they mark, the marks are resolved
  at it, and `view.motionTime` in the answer names it (left out for a scene with no motion). Without it they mark the current pose.

## Review page for a phone

`scene_export_web` with `review: true` (needs `--jobs`) writes `index.html` and `frame.png` under `<jobs>/exports/`. Host
the folder or send it. The reviewer taps to pin and presses Save file or Copy. Pass the text of that file (at most 16 KiB) to
`scene_ask_user` as `reviewFile`: the marks come back with the same fields as a local call, without the PNG. Each export is read once, and
the server remembers the camera of the last 8 exports, so export again after a second read or a restart.
