# Pack: a recipe as a runtime-only web bundle

`crucible pack` compiles a recipe (`format: "crucible.scene"`) in Node into a compact data file, so a web page loads the renderer and the data but not the recipe compiler. The page uses a `<crucible-scene>` element: it shows a poster picture first, then swaps in live 3D when the scene is ready.

This is slice 1 of #2178. It packs a still scene. Scroll, hover and view triggers are below; click triggers come in a later slice.

## Pack a scene

```sh
npx crucible pack scene.cru --out dist/scene
```

Legacy `.json` scene files stay supported too.

It writes into `dist/scene`:

| File | What it holds |
| --- | --- |
| `scene.pack` | the compiled parts (geometry as typed arrays), camera, lighting, effects and the shader modules the scene needs |
| `crucible-scene.js` and its chunks | the runtime: the `<crucible-scene>` element and the renderer |
| `poster.webp` | the poster: rendered from the recipe's camera, or the picture you passed with `--poster` (WebP, PNG or JPEG) |
| `index.html` | a page that uses all of the above |

## The poster

Pack renders the poster itself: it opens the bundle it just wrote in headless Chrome, lets the live element draw the recipe's camera view and saves the canvas as `poster.webp`. The poster is the picture the live 3D settles on, and the element shows it at once, before the renderer has loaded.

| Flag | What it does |
| --- | --- |
| `--poster-size <w>x<h>` | the poster size in pixels, default `1280x720`, each side from 64 to 2560 |
| `--poster <picture>` | use a WebP, PNG or JPEG you rendered instead of rendering one |
| `--no-poster` | write no poster; the element shows a dark box until the 3D is ready |

Rendering needs Chrome (set `CHROME_PATH` to its executable when it is not installed in the usual place). Without Chrome, pack stops and says to pass `--poster` or `--no-poster`.

`--runtime <file>` names a built `crucible-scene.js` when the package has no `build/` folder, such as in a source checkout.

Packing the same recipe twice writes the same `scene.pack` bytes.

## The element

```html
<script type="module" src="https://example.com/scene/crucible-scene.js"></script>
<crucible-scene src="https://example.com/scene/scene.pack" poster="https://example.com/scene/poster.webp" style="height: 480px"></crucible-scene>
```

- The poster draws at once. The element then loads the pack and the renderer, draws the scene and fades the poster out.
- The `state` attribute is `loading`, `live` or `error`. The element fires `crucible-scene-ready` or `crucible-scene-error` (with `detail.message`). After an error the poster stays.
- Changing `src` or `poster` reloads it. It draws again when it changes size.

### Which device draws

The element follows the [device policy](device-policy.md): it draws on WebGPU when the page has a hardware WebGPU adapter and the support check passes the packed scene, and on WebGL2 otherwise. A page on WebGL2 never downloads the WebGPU code, and a page on WebGPU never downloads the WebGL2 renderer unless it falls back. Nothing draws while the element is still, so an idle or offscreen element costs no GPU time on either device.

- `element.device` is `{ requested, backend, gpu, software, tried }`; `tried` lists each device it skipped with the reason, such as `{ backend: 'webgpu', reason: 'volume fog requires WebGL2 (#4363)' }`. The `crucible-scene-ready` event carries it as `detail.device`.
- The `backend` attribute picks a device: `auto` (the default, or the page preference from `?backend=` or `setBackendPreference`), `webgpu` or `webgl2`. A `webgpu` that cannot run puts the element in the `error` state and says why. It never falls back quietly.
- A lost WebGPU device rebuilds the renderer from the scene already in memory, on a fresh WebGPU device the first time and on WebGL2 after a second loss. A WebGPU frame that throws moves the scene to WebGL2 for good. The old picture stays up until the new renderer is ready, and the element fires `crucible-scene-device` with `detail.device` and `detail.reason`. If no device can rebuild it, the element goes to the `error` state.

`npm run smoke:crucible-scene` packs reference scenes, draws each on both devices in headless Chrome, prints the mean FLIP between them and destroys the WebGPU device under a live element to check the recovery.

`crucible-scene.js` imports no `agent-scene` module and none of the MCP capability lists in `agent-scene-capabilities.js`; the names and limits the runtime needs live in small leaf modules. `tests/scene-pack.test.js` checks the import graph.

## Baked light

A recipe `bake` section runs when you pack, in Node. The lightmaps it writes (one texture per part, one byte per channel) travel in `scene.pack`, and the page draws them: it traces no ray and loads no bake code.

A pack carries at most 262,144 lightmap texels (1 MB of raw bytes), a quarter of what a recipe build may trace, because the page downloads every texel. Past that, pack stops and names `bake.texelsPerUnit`: lower it, set `bake.preset` to `"draft"`, or bake fewer and smaller parts.

## Sky and textures

A recipe `environment.hdri` (a bundled name or the ID of an HDR file in the asset catalog) packs as the decoded sky image: RGBE bytes, a third of the floats, with the intensity, rotation, background and sun disc the scene lights with. The page lights the scene with that image instead of a named setup. It loads no HDR code, because the file was decoded when you packed. `keyFromHdri` works too: the pack carries the sky with its sun already split out. A scene without `hdri` packs to the same bytes as before.

A sky image is at most 1024 pixels wide (2 MiB packed; a 128 by 64 bundled sky is 32 KB). A wider file is halved by averaging pixels until it fits. The renderer prefilters any sky down to 1024 pixels for lighting, so the light does not change; only a visible background (`environment.world`) loses sharpness.

A part's texture images (colour, normal, roughness and metal, occlusion and height maps, from a recipe `colorMap` or a placed catalog asset) travel as plain `{ width, height, data }` pixels, with the texture's colour space, wrap and filter, and the part's UVs. The page turns them back into `ImageData`. A pack carries at most 1,048,576 texels of texture images in all (a 1024 by 1024 image, 4 MiB of raw RGBA bytes); an image used by several parts is stored and counted once. Past that, pack names the part that holds the most and what to do: use a smaller map, or take the texture off the parts that need it least. Pixels are stored raw, so a web server's gzip is the only compression, and a photo texture does not shrink much.

A material `pattern` (bricks, planks, concrete, fabric and the other types, or a `graph`) is baked to its colour, normal and roughness and metal images when pack builds the scene, and those images travel like any other texture; the pattern itself is not packed and the page runs no pattern code. A pattern keeps its recipe `resolution` up to 512; if the textures then pass the texel budget, every pattern is baked at 256 before pack refuses. A `graph` pattern with a catalog `image` node needs the catalog, so the command line refuses it and names the material, and Studio's export carries it.

The command line packs a bundled sky (`sky-clouds`, `studio-softbox`) and refuses a sky or image that lives in the asset catalog, naming the field: only Studio and the MCP runtime have the catalog. Studio's web pack export carries both.

## What a pack refuses

Pack names the recipe field and what to change. For now it refuses `motion`, `timeline`, `physics`, `particles`, `postPasses`, `armatures`, the physical `environment.sky`, cascaded shadows, area lights, line art, and material snippets. Scenes light with `environment.setup` or an `environment.hdri` image. The automatic floor is not drawn: put a floor in the recipe.

## What it costs

Measured on `public/recipes/view-transform.json` (a lamp, six parts), gzip -9 of each file, with the same lighting and the same still. The JavaScript numbers are the slice 1 measurement of every file the page downloaded in Chrome; the runtime changed only by the small RGBE decoder.

| | Recipe build (compiler + renderer + recipe) | Packed bundle, probes as floats | Packed bundle, probes as RGBE |
| --- | --- | --- | --- |
| JavaScript | 232,047 B | 113,960 B | 113,960 B |
| Data | the recipe JSON, inside the JavaScript | `scene.pack`, 112,645 B | `scene.pack`, 50,583 B |
| Total | 232,182 B | 226,605 B | 164,543 B |

The baked reflection probes of the lamp's two metal parts were 196 KB of the 351 KB raw pack. A probe is a map of linear colour, so the pack stores it as RGBE (three 8 bit mantissas and one shared exponent per pixel, 4 bytes instead of 12) and the runtime expands it to the `Float32Array` the renderer already takes. Every channel keeps within 1/128 of the brightest channel of its pixel. Raw `scene.pack` went from 350,824 B to 219,764 B. The rest is geometry, which the renderer needs as Float32 positions and normals and Uint32 indices, so pack leaves it as it is.

A glossy variant of `packs/example-starter/recipes/crates.json` (metal crate trim at roughness 0.25, one probe) went from 54,836 B to 42,679 B of gzip data. The still of both scenes, drawn by the packed element, differs from the recipe build by at most 2 of 255 levels in any channel (RMSE 0.014 and 0.047).

A baked room (`tests/fixtures/pack-baked-room.recipe.json` with `bake.preset` set to `"standard"`: six walls, a block, a ball and one lamp; 15,568 lightmap texels), 800 by 600 in GPU Chrome, gzip -9 of each file the page downloaded. This recipe build is bundled with esbuild and every agent-scene module, so its JavaScript is not comparable with the lamp table above:

| | Recipe build | Packed bundle |
| --- | --- | --- |
| JavaScript | 644,298 B | 110,728 B |
| Data | the recipe JSON, 552 B | `scene.pack`, 76,502 B |
| Total | 644,850 B | 187,230 B |
| Bake on the page | about 3.8 s of ray tracing in Node | none |

The two stills are pixel identical (RMSE 0, no pixel differs).

## Triggers

Three attributes move the camera from the page, with no script. The element draws only while a trigger is moving the camera, and goes back to sleeping when it settles.

```html
<crucible-scene src="https://example.com/scene/scene.pack" poster="https://example.com/scene/poster.webp" scroll="orbit 0 90, dolly 1 0.6" hover-tilt="6" view="wide">
  <script type="application/json">{ "wide": {}, "close": { "orbit": 40, "elevation": 10, "dolly": 0.5 } }</script>
</crucible-scene>
```

| Attribute | What it does |
| --- | --- |
| `scroll="orbit 0 90"` | Scrubs the camera with the element's pass through the viewport: the first number is the value when its top edge enters at the bottom, the second when its bottom edge leaves at the top. Kinds: `orbit` (degrees around the up axis), `elevation` (degrees, kept under 85) and `dolly` (distance scale, 0.1 to 10). Join kinds with commas. The scroll listener is attached only while the element is on screen. |
| `hover-tilt="6"` | Leans the camera up to 6 degrees (at most 30) toward the pointer, and eases back when it leaves. Off under `prefers-reduced-motion: reduce`. |
| `view="close"` | Moves the camera to a named view with a short ease. Views are declared in a `<script type="application/json">` child as `orbit`, `elevation` and `dolly` offsets from the scene camera. Remove the attribute to go back. The name is `view`, not `state`, because `state` already reports `loading`, `live` or `error`. Under reduced motion the camera jumps instead of easing. |

The three add up: scroll plus tilt plus the named view. A wrong attribute or an undeclared view name fires `crucible-scene-error` with what to write instead and is ignored; the scene stays `live`. Views read from the pack itself are not supported yet.
