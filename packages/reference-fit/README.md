# `@codepawlhq/crucible-reference-fit`

Helps an agent that rebuilds an object from reference photos know when the model is close. It fits the model's numbers to the photo silhouettes. It decides "done" from a photo left out of the fit. It also measures how far the photos pull the model's surface. It has no dependencies and runs in a browser and in Node.

The full guide is [on the Crucible site](https://crucible.codepawl.com/reference-fit.md).

## Use

```js
import { cameraFromPose, fitNumbers, holdOutCheck, solveCamerasFromPhotos, sweepDepthCpu, createDepthSweepGl } from '@codepawlhq/crucible-reference-fit';

const { pose } = await solveCamerasFromPhotos(photos, masks, intrinsics);
const { camera, crop } = cameraFromPose(pose, 0, intrinsics, { width, height }, { scale });
const fit = fitNumbers({ parameters, steps: 0.05, renderMasks, targetMasks, evaluations: 1500 });
const verdict = await holdOutCheck({ fit: fitOnViews, views, heldOutView: 2 });
const sweep = createDepthSweepGl(gl);
let result;
try {
  result = sweep.sweepDepth({ images, masks, cameras, priorDepths, size: 640, metresPerUnit: 0.001 });
} finally {
  sweep.dispose();
}
const { depths, summary } = result;
```

## Limits

- The camera solve needs exactly three photos of one textured object and the intrinsics (from EXIF or a guess). A weakly textured object can leave a camera off by about 2 degrees. It takes about 3.5 to 4 s for 1600 x 1200 photos in Chrome with GPU matching and workers, 8 to 13 s on the CPU alone.
- The hold-out check is valid only when the cameras are fixed and not part of the fit.
- `sweepDepthCpu` takes images up to 256 px square. The WebGL2 sweep takes exactly 3 photos up to 2048 px square and needs `EXT_color_buffer_float`.
