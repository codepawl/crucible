# Crucible guide

Build a scene once. Make it interactive. Export the frame or film.

Crucible is a WebGL2 graphics toolkit with shared geometry, deterministic animation and a bounded media pipeline. It is not API-compatible with Three.js and does not provide a Blender-style modeling editor.

## Render a PNG from a script without MCP

A coding agent that has no MCP client can still produce an image from the installed package. This script writes the picture below to `box.png`.

![A rounded orange box on a dark floor, the PNG that the script writes](https://crucible.codepawl.com/docs-media/guide-script-box.webp "The output of the script below.")

The renderer needs a browser. The script serves one page over HTTP and reads the canvas back through `playwright-core`, which the package already depends on.

| Need | Detail |
| --- | --- |
| Browser | Installed Google Chrome. Use `executablePath` instead of `channel` for another Chromium. |
| Folder | Run the script from the folder that holds `node_modules`. |
| Import map | It assumes the alias install (`node_modules/crucible`). After a plain `npm install @codepawlhq/crucible`, use `node_modules/@codepawlhq/crucible` in the map. |

```js
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const page = `<!doctype html>
<script type="importmap">{ "imports": { "crucible": "/node_modules/crucible/build/crucible.module.js" } }</script>
<canvas width="512" height="512"></canvas>
<script type="module">
  import { CrucibleRenderer, box } from 'crucible';
  const parts = [{
    name: 'Box',
    geometry: box(),
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.3, 0.2], metallic: 0, roughness: 0.35, emission: 0 },
  }];
  const canvas = document.querySelector('canvas');
  new CrucibleRenderer(canvas, parts, { samples: 4, memoryBudgetMiB: 256 }).render({ eye: [3, 2.5, 4], target: [0, 0, 0] });
  window.pngDataUrl = canvas.toDataURL('image/png');
</script>`;

const server = createServer(async (request, response) => {
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
    return;
  }
  try {
    const file = await readFile(`.${request.url}`);
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(file);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch({ channel: 'chrome' });
const tab = await browser.newPage();
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction(() => window.pngDataUrl);
const dataUrl = await tab.evaluate(() => window.pngDataUrl);
await writeFile('box.png', Buffer.from(dataUrl.split(',')[1], 'base64'));
await browser.close();
server.close();
```

The canvas is read in the same task as the render, so no `preserveDrawingBuffer` option is needed. The `matrix` is a column-major 4x4 transform, and `box()` is a unit cube centred on the origin.

The frame clears to a dark grey behind the scene. These options and calls change that:

| Option or call | Effect |
| --- | --- |
| `background: [red, green, blue]` or `[red, green, blue, alpha]` | Renderer option, each value `0` to `1`. |
| `renderer.setBackground(color)` | Sets the color between frames. `setBackground(null)` restores the grey. |
| `transparent: true` | The canvas clears to nothing unless you give a `background`, whose alpha then shows the page behind the canvas. |

A scene sky or environment background still covers it. The scene recipe's background field does not reach this option yet.

The MCP server (`crucible-mcp`) is the route for scene recipes, review grids and video. `npm run render` in a source checkout exports video.

## Addons and limits

### Core exports

Core exports are available from `crucible`:

| Export | Purpose |
| --- | --- |
| VERSION | Build version from the package metadata |
| CrucibleRenderer | WebGL2 rendering and owned GPU resources |
| box, cylinder, sphere, torus | Shared primitive geometry |
| exportGlb | Geometry and basic material export |
| RENDER_PRESETS | Dimensions, MSAA, FPS and budgets for media |
| planRenderSize | Plan dimensions against the estimated allocation budget |
| estimateFrameBytes | Estimate targets and staging for a frame |
| assemblyOffset | Compute section and small-detail displacement |
| cameraView, fitOrthographicHeight | Axis cameras and fitted bounds |
| EFFECT_PRESETS, resolveEffects | Named looks and validated effect settings |
| createAnimationClip, sampleAnimationClip, createAnimationPlayer | Validate tracks, sample time and bind part animation |

### Memory budget

Without `memoryBudgetMiB` the renderer sizes its budget to the first scene. When a later `replaceParts` adds geometry or textures that no longer fit, the budget grows to hold them instead of throwing. The ceiling is 512 MiB, or 1024 MiB on a device that reports 8 GiB or more. A `memoryBudgetMiB` that you pass is never changed.

| Function | Input | Returns |
| --- | --- | --- |
| `planRenderSize` | width, height, pixelRatio, samples, memoryBudgetMiB, geometryBytes, textureBytes, hdr, bloom, shadowResolution, maximumSize | Actual dimensions, estimatedBytes and reduced status |
| `estimateFrameBytes` | `(width, height, samples, shadowResolution, { hdr, bloom })` | Estimated target storage |
| `estimateTextureBytes` | `(width, height)`, whole sizes from 1 to 65536 | Estimated texture bytes |

Neither estimate measures total VRAM.

### Addon imports

Addons are separate imports, so the core stays small.

| Import | Holds |
| --- | --- |
| `crucible/addons/model` | loadSampleModel, assembleSampleModel |
| `crucible/addons/nature` | createNatureWorld |
| `crucible/addons/motion` | createMotionScene |
| `crucible/addons/canvas2d` | 2D recipes |
| `crucible/addons/gltf` | Optional asset decoding |

The [three.js bridge](https://github.com/codepawl/crucible/blob/main/docs/three-bridge.md) imports a three.js object tree as parts and exports parts back to three.js objects and GLB.

### Built-in addons

Every built-in addon ships inside `@codepawlhq/crucible/addons/*`, so you only pay the bundle cost of what you import.

```addons
```

Other people's addons follow the [addon contract](addons.md) on the [Marketplace](https://crucible.codepawl.com/marketplace.html#community-addons). An addon has a peer dependency on Crucible, the `crucible-addon` keyword and a `crucible` manifest.

## Release and source availability

Crucible targets WebGL2. Check the installed package version and the release metadata before you use an API.

| Source | Says |
| --- | --- |
| [Release metadata](/release.json) | The published package and browser module. |
| `CHANGELOG.md` in the checkout | The released features. |
| Files in `changes/` | The notes of unreleased work. Source checkouts can hold changes beyond their package version. |
| [GLB snapshot contract](/export-glb.md) | Geometry, colors, UVs, HDR emission and current morph weights. |

Module contracts define their own resource limits and disposal requirements.
