# Reference fit

An agent that rebuilds an object from reference photos drifts, and it says it is done while the model is still far off. The `@codepawlhq/crucible-reference-fit` addon gives three checks that fix most of that. All three run in a browser or in Node with no model and no server.

These numbers come from the experiment behind this package (issue #4294), on synthetic renders and on real multi-view photos with a structured-light scan as the ground truth. The tests here check the same behaviour on small synthetic scenes:

| Step | What it fixes | Measured |
| --- | --- | --- |
| Solver fit | The agent picks the parts and a solver fits every number against the silhouettes. | Held-out silhouette agreement went from about 0.70 to 0.93. |
| Hold-out check | The agent says "done" too early. | The left-out photo predicted agreement on unseen views within 0.01. The agents alone claimed done on every run. |
| Photo depth check | You have no scan to compare with. | It ranked candidates like their true surface error (rank correlation 0.95 to 0.98). Pulling the model toward it cut the median surface error from 4.5 mm to 2.0 mm on a real object. |

The WebGL2 depth check matched the reference implementation with a median depth difference of 0.03 mm. On a desktop GPU (RTX 3060), this package sweeps three 640 px photos over 25 mm in about 530 ms warm, counting the CPU preparation and the read-back. The sweep passes alone took about 165 ms in the experiment.

## The three steps

Install the package beside `@codepawlhq/crucible`: `npm install @codepawlhq/crucible-reference-fit`. The main functions take one options object (`maskIou` and `depthError` take their arrays directly) and throw an error that says what to pass.

### 1. Fit the numbers

The agent chooses the parts: how many, and which primitive each one is. `fitNumbers` then fits every number of those parts, such as positions, sizes and angles, by coordinate descent. You give it a `renderMasks(parameters)` function that draws your model for every photo, so any renderer works: the Crucible preview, or a software rasteriser.

```js
import { fitNumbers } from '@codepawlhq/crucible-reference-fit';

const result = fitNumbers({
  parameters: [0, 0, 0, 0.6, 0.7, 0.45],
  steps: 0.1,
  lower: [-2, -2, -2, 0.05, 0.05, 0.05],
  renderMasks: parameters => ({ masks: drawMasks(parameters), depths: drawDepths(parameters) }),
  targetMasks,
  evaluations: 1500,
});
```

The score is the mean silhouette IoU over the photos. With `depth: { targets, cap: 0.02, weight: 0.5 }` it also subtracts a depth penalty against the target depth maps. `cap` is in the units of the depth maps: 0.02 is 2 cm for depth maps in metres, and 20 is 2 cm for depth maps in millimetres (`metresPerUnit: 0.001`). Pick a cap in the size of the errors you want to tell apart, or 1 mm and 5 mm errors both saturate at the maximum penalty. Each parameter tries a step each way and keeps the first change that helps, then grows its step by 1.5. A parameter with no gain shrinks its step by 0.6. `evaluations` is a hard cap, at most 100000. The result holds `parameters`, `score`, `initialScore`, `history` and `evaluations`.

Return `null` from `renderMasks` for numbers your model cannot build. The fit steps back from them.

### 2. Decide "done" from a photo left out

`holdOutCheck` fits on every photo but one and scores the left-out photo.

```js
import { holdOutCheck } from '@codepawlhq/crucible-reference-fit';

const { heldOutIou, passed } = await holdOutCheck({ fit: fitOnViews, views, heldOutView: 2, threshold: 0.92 });
```

`fit(trainingViews)` fits your model and returns `{ renderMask(view) }`. Each view holds a `targetMask` and anything else your fit needs, such as its camera. The check passes when the left-out IoU reaches the threshold, 0.92 by default.

The score predicts how the model looks from a new view only when the cameras are fixed. If the fit also moves the cameras, a camera can bend to explain the left-out photo. Solve or measure the cameras first.

### 3. Check the depth against the photos

A plane sweep slides each pixel's surface point along its ray around the model's depth. At each step it warps the other photos through that point and scores the match with normalised cross-correlation. The offset where the photos agree is the photo depth for that pixel, kept only when the peak is clear.

```js
import { createDepthSweepGl, sweepDepthCpu } from '@codepawlhq/crucible-reference-fit';

const sweep = createDepthSweepGl(canvas.getContext('webgl2'));
let result;
try {
  result = sweep.sweepDepth({
    images, masks, cameras, priorDepths, size: 640, metresPerUnit: 0.001, searchMm: 25, window: 9,
  });
} finally {
  sweep.dispose();
}
const { depths, summary } = result;
```

`images` are grayscale photos: a `Float32Array` holds values from 0 to 1, a `Uint8Array` or `Uint8ClampedArray` holds 0 to 255. `dispose()` frees the GPU programs; call it when you are done, and a disposed sweep throws if you call it again. `masks` mark the object (Uint8Array), and the window must not be larger than the image. `cameras` are `{ eye, target, up, fov }` with `fov` the vertical angle in degrees. `priorDepths` is the model's depth per pixel along each camera's forward axis, NaN where the model misses. Photos are square. `metresPerUnit` says how long one unit of the cameras and depths is.

`depths` holds the refined depth per photo, NaN where the photos give no clear answer. Pass these as `depth.targets` of `fitNumbers` to pull the model toward the photos. `summary` has four numbers:

| Number | Meaning |
| --- | --- |
| `keptFraction` | Confident pixels divided by usable pixels. |
| `medianMoveMm` | The median distance the photos moved the surface. |
| `meanMoveMm` | The mean of the same distances. |
| `within3MmOfUsable` | Confident pixels that moved at most 3 mm, divided by usable pixels. |

A small pull over a large kept fraction means the surface agrees with the photos.

`sweepDepthCpu` has the same options and result. It is plain JavaScript for images up to 256 px square and is the reference the GPU version is checked against. The WebGL2 version needs exactly 3 photos and the extension `EXT_color_buffer_float`, and throws an error that says so when the extension is missing.

## Limits

- The camera solve from photo features is not included. It needs a feature detector in WebAssembly and is not measured in a browser yet. The cameras must be known or solved before you build.
- The hold-out check needs fixed cameras.
- The depth sweep finds the right depth on textured surfaces. A plain, untextured area gives no clear peak, so those pixels come back as NaN. A few wrong peaks can remain near silhouette borders.
- The sweep looks at most 100 mm either side of the model's depth.

## Check it

`node --test tests/reference-fit.test.js` runs the tests on synthetic scenes. `npm run check:reference-fit-gpu` runs the WebGL2 sweep in headless Chrome on a real GPU and compares it with the CPU reference. It refuses a software renderer, so it needs a machine with a real GPU. Set `CHROME_PATH` to your Chrome when it is not at `C:/Program Files/Google/Chrome/Application/chrome.exe`. It also checks a scene where the reference camera's field of view differs from the other two.
