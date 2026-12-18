# `@codepawlhq/crucible-reference-fit`

Helps an agent that rebuilds an object from reference photos know when the model is close. It fits the model's numbers to the photo silhouettes. It decides "done" from a photo left out of the fit. It also measures how far the photos pull the model's surface. It has no dependencies and runs in a browser and in Node.

The full guide is [on the Crucible site](https://crucible.codepawl.com/reference-fit.md).

## Use

```js
import { fitNumbers, holdOutCheck, sweepDepthCpu, createDepthSweepGl } from '@codepawlhq/crucible-reference-fit';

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

- The cameras must be known or solved before you build. The camera solve from photo features is not included.
- The hold-out check is valid only when the cameras are fixed and not part of the fit.
- `sweepDepthCpu` takes images up to 256 px square. The WebGL2 sweep takes exactly 3 photos up to 2048 px square and needs `EXT_color_buffer_float`.
