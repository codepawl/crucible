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

## Solve the cameras from three photos

The fit and the depth check need the camera of each reference photo. `solveCamerasFromPhotos` finds them from the three photos alone, so three phone photos of an object are enough to start. It returns the rotation and position of each camera in one frame where the second camera is one unit from the first. That unit is arbitrary, so scale the result to metres from one length you know on the object.

On 49 photo triples of two public scan datasets with calibrated cameras as the truth, the median worst relative rotation error was 0.29 degrees, against 0.44 for the solver this one replaced, and the geometry step took about 0.2 s on a CPU against 3.8 s. The tests here recover the cameras of a synthetic textured scene to well under 1 degree.

```js
import { solveCamerasFromPhotos } from '@codepawlhq/crucible-reference-fit';

// photos: three { width, height, data } with one gray byte per pixel, all the same size.
// masks: three { width, height, data } of the same sizes, above 0 on the object.
// intrinsics: [fx, 0, cx, 0, fy, cy, 0, 0, 1] in pixels of the full-size photo.
const { pose } = await solveCamerasFromPhotos(photos, masks, intrinsics);
// pose.order: which photo each entry is, for example [1, 0, 2].
// pose.rotations[i]: 9 numbers, row-major, world to camera. pose.translations[i]: 3 numbers.
// pose.flagged: true when the third camera is a guess or the three photos disagree with it. Check it before you trust the result.
```

A point `(X, Y, Z) = R * world + t` lands at pixel `(fx * X / Z + cx, fy * Y / Z + cy)`: the camera looks along +Z and Y points down the photo. The options are `seeds` (how many RANSAC seeds, default 1), `nearest` (a GPU matcher, below) and `maximumFeatures` (default 4000). The result also holds the per-seed `runs`, `featureCounts` and `matchCounts`.

How it works: difference-of-Gaussians features (Lowe, 2004) with the RootSIFT descriptor on each photo at its full size, exact ratio matching in both directions, then a five-point essential matrix (Nister, 2004) per strong pair found by PROSAC sampling and MSAC scoring with local optimisation. The best few root hypotheses each place the third photo by PnP, and the one all three photos agree with most is kept, then bundle adjustment polishes the tracks. When a photo shares too few points to place, the solve falls back step by step: other seeds, the camera from one pair alone, relaxed thresholds and last a guess. `pose.flagged` is true for a guess or a fallback the photos disagree with, and each run says which step it used in `fallback`. One seed is the default; with `seeds` above 1 a consensus combines the runs: the geodesic median of each rotation and the median of each camera centre, after leaving out a seed with points behind a camera or a three-view reprojection median over twice the typical one.

To use the GPU and your own workers, call the steps yourself. `createGpuMatcher(canvas)` gives the same matches as the CPU matcher with WebGL2 and `EXT_color_buffer_float`, and each seed is an independent `solveCameras` call:

```js
import { consensusPose, createGpuMatcher, prepareInput } from '@codepawlhq/crucible-reference-fit';

const input = await prepareInput(photos, masks, intrinsics, { nearest: createGpuMatcher(canvas) });
// input is plain data: post it to one worker per seed, which runs solveCameras(input, { seed }) and posts the run back.
const runs = await Promise.all([0, 1, 2].map(seed => runInWorker(input, seed)));
const pose = consensusPose(runs);
```

### One GPU session for the detector, the matcher and the depth sweep

`await createReferenceFitGpu(target, { backend })` gives one session that holds the detector, the matcher and the depth sweep, on WebGPU compute shaders first, WebGL2 as the fallback and the CPU last. You do not have to choose: `backend: "auto"` (the default) takes WebGPU, then WebGL2, and resolves to `null` (run on the CPU) when neither works. Software adapters and software WebGL2 renderers count as unavailable in `"auto"`, because they are slower than the CPU. `"webgpu"` and `"webgl2"` force one and throw an error that says what is missing; `"cpu"` returns `null`; `onFallback(backend, error)` is called for each backend `"auto"` had to skip. The session has `backend` ("webgpu" or "webgl2"), `renderer`, `detect`, `match`, `depthSweep`, `dispose` and `ready`, with the same options and results on both backends.

`target` may be left out, or be:

- a handle from `acquireDevice({ supports: ['webgpu', 'webgl2', 'cpu'] })`. The session keeps the selected backend, even in `auto`. A CPU handle returns `null`. If a shared device fails, acquire a new handle before retrying.
- a `GPUDevice`, such as the engine's shared device, so the addon never imports core. It is used as it is and `dispose()` never destroys it.
- a `WebGL2RenderingContext`, such as the renderer's own: every call saves the GL state it touches (bindings, viewport, enables, pixel storage) and puts it back, so the renderer carries on unchanged.
- a canvas or `OffscreenCanvas`, from which a WebGL2 context is taken.

With no target, WebGPU asks for a high-performance adapter and its own device (destroyed on `dispose()`), and WebGL2 uses a new `OffscreenCanvas`. When a device or context is lost the next call of that session throws an error that says to create a new session; nothing is recreated for you, so a long-lived page creates a session per solve or catches that error. The pipelines compile before the promise resolves (in parallel), so decode your photos while it runs. Photos and descriptor arrays stay uploaded between calls, keyed by the array object, so leave them unchanged in place.

```js
import { createReferenceFitGpu, solveCamerasFromPhotos } from '@codepawlhq/crucible-reference-fit';

const sessionPromise = createReferenceFitGpu(engineDevice); // a GPUDevice, a WebGL2 context, a canvas or nothing
const photos = await decodeThreeGrayPhotos(); // the pipelines compile while this runs
const session = await sessionPromise; // null means the CPU
const { pose, device } = await solveCamerasFromPhotos(photos, masks, intrinsics, { gpu: session ?? undefined });
// Shortest form: { gpu: "auto" } makes a session, uses it, disposes it and falls back to the CPU; result.device says which one ran.
// session.detect(photo, options), session.match(...), session.depthSweep(options) and session.dispose() are the pieces.
```

`solveCamerasFromPhotos` without `gpu` runs on the CPU, which is what Node has; a page should pass `gpu: "auto"` (or its own session). `result.device` is "webgpu", "webgl2" or "cpu".

The WebGPU kernels are WGSL compute shaders on storage buffers with one compact read-back per stage: the Gaussian blur and the depth sweep's horizontal window sums use workgroup-shared tiles, the orientation and descriptor histograms use one workgroup per keypoint with private slices summed in a fixed order, and the exact matcher keeps tiles of the other descriptor set in workgroup memory with integer distances. They need no flags in Chrome on a desktop GPU (headless Chrome with `--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist` gave a real adapter) but need a secure context (https or localhost).

With `gpu` the detector and the matcher run on the GPU; `detector: 'cpu'` keeps the detector on the CPU and still matches on the GPU, and `prepareInput` takes the same options. The GPU detector follows `detectDog`'s options and result. It builds the Gaussian scale space on float textures, finds and refines the extrema and builds the orientation and descriptor histograms on the GPU, and the CPU does the serial rest (ranking by response, so only the strongest `maximumFeatures` are described, peaks, clipping, RootSIFT). Float32 on the GPU differs from the CPU's float64 only in the last bits: on the synthetic scene every CPU keypoint has a GPU keypoint within 0.5 px and 0.5 scale level, the descriptors of those pairs differ by at most 0.006 in unit length (one quantisation step in a value or two) and the cameras solved from them differ by under 0.05 degrees. Two GPU runs give identical bytes on this GPU, but that is not promised across GPUs and drivers. `node scripts/check-reference-fit-gpu.mjs` measures all of this in headless Chrome on a real GPU.

Measured on this machine class (RTX 3060 in headless Chrome, three synthetic 1600 x 1200 photos; "new" is the first solve on a new session, "warm" the next one):

| | CPU | WebGL2 new / warm | WebGPU new / warm |
|---|---|---|---|
| Detector, ms per photo | 664 | 108 / 91 | 48 / 44 |
| Whole solve, ms | 8199 | 573 / 451 | 253 / 216 |

Almost all of the difference to the CPU is the matching and the detection.

Then turn each camera into the fit's `{ eye, target, up, fov }`. The fit's cameras look through the centre of a square image, so `cameraFromPose` also says which square of the photo to cut out: centred on the principal point, within half a pixel. Cut it, resize it to the fit's image size and go on with the steps above. The square is as large as fits around the principal point, so on a photo whose object sits near a side it can cut the object off: frame the object near the middle.

```js
import { cameraFromPose } from '@codepawlhq/crucible-reference-fit';

// photo is the index in the photos you passed. scale turns the pose's unit into metres, from one length you know.
const { camera, crop } = cameraFromPose(pose, photo, intrinsics, { width: 1600, height: 1200 }, { scale });
// crop: { left, top, size } in pixels of the full photo. camera: { eye, target, up, fov } for that square.
```

The solve needs the intrinsics and does not estimate them: take the focal length from the photo's EXIF data or guess it. Each source file of the solve names the papers it is written from.

## Limits

- The camera solve needs exactly three photos of one object, texture to find features on, and the intrinsics (from EXIF or a guess). A weakly textured object can leave a camera off by a degree or two: look at `pose.flagged`.
- The hold-out check needs fixed cameras.
- The depth sweep finds the right depth on textured surfaces. A plain, untextured area gives no clear peak, so those pixels come back as NaN. A few wrong peaks can remain near silhouette borders.
- The sweep looks at most 100 mm either side of the model's depth.

## Check it

`node --test tests/reference-fit.test.js tests/reference-fit-camera-solve.test.js` runs the tests on synthetic scenes. `npm run check:reference-fit-gpu` runs the WebGL2 and the WebGPU paths in headless Chrome on a real GPU (sweep, matcher, detector, whole solve, device handling) and compares them with the CPU reference; `CHECK_BACKENDS` (default `webgl2,webgpu`) and `CHECK_PARTS` (default `sweep,detector,solve,state,device`) pick what runs. It refuses a software renderer, so it needs a machine with a real GPU. Set `CHROME_PATH` to your Chrome when it is not at `C:/Program Files/Google/Chrome/Application/chrome.exe`. It also checks a scene where the reference camera's field of view differs from the other two.

## Match one photo from a fixed viewpoint

Use `fitLens` when you know where the camera sits and which way it faces. Give it 2 to 4096 world points with their matching photo coordinates. Spread them across the frame and leave a few out to check later. The fit assumes square pixels and a perspective lens without distortion. Width and height each run from 2 through 4096. Measure continuous columns and rows from the top left, with the first pixel centre at (0.5, 0.5).

```js
import { fitLens } from '@codepawlhq/crucible-reference-fit';

const pose = { eye: [0, 0, 0], target: [0, 0, -1] };
const { fov, shift, rmsPixels } = fitLens({
  ...pose, width: 500, height: 800,
  landmarks: [
    { point: [-1, 0, -4], pixel: [100, 500] },
    { point: [1, 1, -4], pixel: [400, 350] },
    { point: [0, -0.5, -2], pixel: [250, 650] },
  ],
});
const camera = { ...pose, fov, shift };
```

Use this camera in a Crucible recipe with the same aspect ratio. This example gives about 67.38 degrees and a shift of [0, 0.125]. The square-image depth sweep above assumes a centred camera, so it ignores shift. The solver minimises squared pixel distances. It also returns the focal length in pixels (`focalPixels`), each distance in input order (`errors`) and their root mean square (`rmsPixels`). Small errors measure agreement with your marks. Depth and pose still come from you.
