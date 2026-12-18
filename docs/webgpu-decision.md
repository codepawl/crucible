# WebGPU decision (issue #56)

Decision (updated for #4350): WebGPU is the default wherever the page can run it, and WebGL2 is the fallback and an explicit option. The engine picks the device itself through `src/device-policy.js` ([device-policy.md](device-policy.md)); the epic lands it one slice at a time, and a page only moves once its look is approved. Until a page moves, WebGL2 stays its renderer.

The original decision from issue #56 was to wait. The measurements below still hold.

Original decision: wait. WebGL2 stays the only backend of the real-time renderer. Revisit when a feature needs compute and the CPU path has been measured as the bottleneck, not before.

## What was tested

There is no WGSL port of the Crucible shaders, and writing one is the work this decision avoids. The spike draws the `bench/runtime` scenes `instanced-objects`, `many-materials` and `large-mesh` (the scenes where three.js wins, `bench/runtime/PROFILE.md`) with three.js 0.186.1 on its WebGL2 renderer and on its WebGPU renderer, with the same geometry, materials and lights. This is a proxy: it tells what the API and the driver stack change for a full PBR scene, not what a Crucible WGSL backend would cost. The spike draws `instanced-objects` as individual meshes (the bench's non-instanced three.js variant), so it is a heavier draw-call load than the 3-draw Crucible run. The Crucible rows come from `node bench/runtime/run.mjs --engine Crucible --frames 20` in the same session.

## Is WebGPU available in headless Chrome here

| Chrome flags | `navigator.gpu` adapter | Source |
| --- | --- | --- |
| none (headless) | NVIDIA Ampere, 21 features, device created | measured |
| `--enable-unsafe-webgpu` | same adapter, 25 features | measured |
| `--use-angle=swiftshader --enable-unsafe-swiftshader` (what `scripts/agent-runtime.mjs` passes for the `cpu` backend) | `null` | measured |
| `--disable-gpu`, with or without `--enable-unsafe-swiftshader` | `null` | measured |
| `--enable-unsafe-webgpu --enable-unsafe-swiftshader --use-webgpu-adapter=swiftshader` | Google SwiftShader adapter, device created | measured |

The page must be a secure context: `about:blank` has no `navigator.gpu`, an `https://` or `localhost` page does (measured).

So on a machine with a GPU, headless Chrome has WebGPU with no flags. There is no automatic software fallback: the MCP `cpu` job, which forces SwiftShader for WebGL, would get no adapter and would need a different flag set to reach SwiftShader's Vulkan adapter. A CPU-only CI machine therefore needs an explicit flag, and the WebGPU software path is a different implementation from the WebGL one (inferred).

## Frame time and first frame

Three.js, same scenes, median frame after 20 warmup frames (60 frames on the GPU, 8 on SwiftShader). The frame time includes the wait for the GPU to finish (`readPixels` for WebGL, `queue.onSubmittedWorkDone()` for WebGPU), so WebGPU carries a round trip of a few milliseconds that the WebGL wait may not (inferred from `large-mesh`, where CPU submit is 0.28 ms and the frame is 3.51 ms). All numbers are measured.

RTX 3060:

| Scene | WebGL first frame | WebGPU first frame | WebGL frame | WebGPU frame |
| --- | --- | --- | --- | --- |
| `instanced-objects` | 123 ms | 797 ms | 6.81 ms | 18.52 ms |
| `many-materials` | 213 ms | 485 ms | 3.48 ms | 9.01 ms |
| `large-mesh` | 441 ms | 653 ms | 0.80 ms | 3.51 ms |

An earlier run of `instanced-objects` with the Chrome frame-rate limit left on gave 98 ms and 656 ms first frame, 4.37 ms and 16.78 ms frame, so the order did not change.

SwiftShader (WebGL through `--use-angle=swiftshader`, WebGPU through SwiftShader's Vulkan adapter):

| Scene | WebGL first frame | WebGPU first frame | WebGL frame | WebGPU frame |
| --- | --- | --- | --- | --- |
| `instanced-objects` | 288 ms | 719 ms | 48.6 ms | 146.7 ms |
| `many-materials` | 424 ms | 766 ms | 266.1 ms | 384.5 ms |
| `large-mesh` | 983 ms | 1,160 ms | 235.3 ms | 419.1 ms |

Crucible on its own pipeline (HDR target, MSAA, shadows, post), same session:

| Scene | RTX 3060 first frame | RTX 3060 frame | SwiftShader first frame | SwiftShader frame |
| --- | --- | --- | --- | --- |
| `instanced-objects` | 896 ms | 2.2 ms | 1,505 ms | 389 ms |
| `many-materials` | 720 ms | 3.95 ms | 2,353 ms | 1,261 ms |
| `large-mesh` | 1,013 ms | 3.79 ms | 2,737 ms | 1,332 ms |

What this says:

- Three.js on WebGPU was slower than three.js on WebGL2 in all 6 pairs: 2.6 to 4.4 times the frame time on the GPU, 1.4 to 3.0 on SwiftShader, and 1.2 to 6.5 times the first frame (measured). A new API did not remove the first-frame compile cost: WebGPU had to build its pipelines too.
- On the fallback, WebGPU on SwiftShader was 1.4 to 3.0 times the WebGL frame (measured). The Crucible gap on SwiftShader is the per-pixel cost of one large lit shader with MSAA and an HDR target (`PROFILE.md`), which runs on the CPU either way; a graphics API does not change that (inferred).
- The 3.4 s first-frame cost that `PROFILE.md` found in ANGLE's compile of the 37,179 character fragment shader was already cut to 0.7 to 1.0 s on the GPU by `#define` specialization, which is a WebGL change that needs no new backend (measured, `PROFILE.md`).
- Not measured: a hand-written WGSL port of the Crucible shader. A hand-written WGSL path could differ from three.js's generated shaders, and these numbers do not say by how much.
- Pictures were not compared pixel for pixel. The share of non-background pixels matched between backends in every scene (0.36, 0.87, 0.29, measured), which shows the same scene was drawn and nothing more.

## Bundle size

A scene with a box, one light and a standard material, built with Vite and esbuild minify, in a clean entry (measured). These are three.js numbers, not Crucible numbers.

| Entry | Minified | Gzip |
| --- | --- | --- |
| `three` WebGLRenderer | 652,365 | 143,089 |
| `three/webgpu` WebGPURenderer (it carries its own WebGL2 fallback backend) | 1,023,136 | 236,780 |
| both imported | 1,449,769 | 329,427 |

For Crucible, the lit box is 58,928 bytes gzip (`npm run size`, 2026-10-31, against a goal of 50,000 and three.js at 133,652) and `entry:core` has a budget of 82,600 (`bench/size/budgets.json`). A second backend means a second set of shaders, pipelines and resource code. Counting template-literal text in the 7 files that hold GLSL gives 1,377 non-blank lines (an upper bound, some are JS strings): `shaders.js` 847, `post.js` 244, `environment.js` 163, `camera-effects.js` 67, `ambient-occlusion.js` 45, `render-passes.js` 4, `gl-program.js` 7. The `context.` call count is 357 in `renderer.js`, 34 in `environment.js`, 25 in `render-passes.js`, 24 in `camera-effects.js` and 12 in `gl-program.js`, about 450 call sites in total (measured by grep). Guessed: carrying both backends adds 25 to 45 KB gzip to core, because WGSL is wordier than GLSL and WebGPU needs explicit pipeline and bind group code; which would move the lit box further from its 50,000 goal. This estimate was not built.

## Which shader features would need rewriting

All of them, because GLSL ES 3.00 is not WGSL. The features that carry the most risk (found by grep, so a list of where, not a cost):

- `texelFetch` in `shaders.js` and `render-passes.js`, `dFdx` in `shaders.js`, `ambient-occlusion.js` and `splat-shader.js` (WGSL has `textureLoad` and `dpdx`, with uniformity rules that reject some of the current code).
- `discard` in `shaders.js` and `gl_VertexID` in `shaders.js` and `gl-program.js`.
- `textureLod` in `environment.js` and `splat-shader.js`: the environment prefilter and BRDF programs that `PROFILE.md` timed at 326 and 224 ms.
- `blitFramebuffer` and `renderbufferStorageMultisample` in `renderer.js`: WebGPU has no renderbuffers or blit, so the MSAA resolve becomes a render pass resolve target.
- `EXT_color_buffer_*` in `environment.js` and `renderer.js`, and `KHR_parallel_shader_compile` in `gl-program.js`, which `createRenderPipelineAsync` replaces.
- Timer queries (`createGpuTimer`) become timestamp queries, which Chrome can hide behind a permission.

Estimate (guessed): about 1,400 lines of WGSL plus a rewrite of the roughly 450 call sites in `renderer.js` and its 4 neighbours, which is weeks of work and a second picture to keep equal to the first by the 16-image reference check.

## Browser support

From primary sources, read on 2026-10-31:

- MDN browser-compat-data `api/GPU.json` (main branch): Chrome 113 on ChromeOS, macOS and Windows (marked partial until 144), Chrome 144 adds Linux on Intel Gen12 and newer only; Chrome Android 121; Firefox 141 on Windows, 145 on macOS Tahoe with Apple silicon, 147 on older macOS with Apple silicon, no Intel Mac and no Linux, no service workers; Safari 26 (iOS, iPadOS and visionOS mirror it). Status: not experimental, on the standards track.
- web.dev, "WebGPU is now supported in major browsers", published 2025-11-25: Chrome and Edge 113 on Windows (Direct3D 12), macOS and ChromeOS; Android 121 for Android 12 or newer with Qualcomm or ARM GPUs; Linux in progress; Firefox 141 Windows and 145 macOS Tahoe ARM64; Safari 26 on macOS, iOS, iPadOS and visionOS.

The issue text says MDN marks WebGPU as limited availability; that is true of the MDN page as the issue cites it, and the compat data still lists Firefox as partial and Linux, Android Firefox and Intel Macs as unsupported (2026-10-31). Coverage is wide for a viewer on current Windows, macOS, iOS and Android. It is not yet something a default can rely on, and WebGL2 reaches every one of those browsers (inferred).

## What an agent gains

- Compute shaders could speed up work that is CPU now: cloth, particles, light bake, subdivision, culling. None of the recipes has been measured as too slow; their budgets are bounded on purpose (inferred from the changelog limits).
- An agent's value in this engine is that a seek gives the same bytes. The smokes compare PNG bytes through the MCP preview on SwiftShader. Compute results can differ between adapters (floating-point order, atomics), so a GPU path would weaken that check unless it were run only for offline rendering (inferred).
- The MCP runtime depends on a CPU renderer that works with no GPU. Today's WebGPU has no such path without extra flags, and was slower on SwiftShader in this spike (measured above).
- Per-tool-call success, the measure the project uses for agent features, does not depend on the backend (inferred).

## Done conditions of the issue

The decision is written with its measurements: yes, this file. The three options: adopt, adopt for offline only, wait. Chosen: wait.

When to look again:

- A feature on the roadmap measured as too slow on the CPU and needing compute (not before), or
- the MCP `cpu` backend needs a different software renderer, or
- a three.js WebGPU frame beats WebGL2 on the same scenes on the 3060 on a quiet GPU.

Not verified: a WGSL port of the Crucible shaders; WebGPU timing on a quiet GPU (the RTX 3060 was shared); Firefox, Safari and Android behaviour (support facts only come from MDN and web.dev); the bundle growth of a real second backend.

## The Glaze backend boundary (issue #901)

`src/glaze-backend.js` names what the real-time renderer asks of a graphics API: create buffers and vertex arrays, multisample/resolve targets and auxiliary multisample colour attachments, single-sample colour/depth framebuffer targets and 2D/3D/array/half-float/data textures, upgrade depth stores to 32-bit float, start/finish/compile programs, set uniforms and vertex attributes, bind texture units and mipmaps, draw indexed/instanced or fullscreen passes and texture levels, resolve MSAA, copy depth and framebuffers, control render state/winding/clip-control/depth-clear, query extensions and read pixels or integer textures. `src/glaze-backend-webgl2.js` is the only implementation and issues the calls the renderer and addons made themselves before, in the same order. `CrucibleRenderer` (`src/renderer.js`, including shadow, sky, environment background, ambient occlusion, post, blend, texture, buffer and uniform calls), `src/clip-planes.js`, `src/float-output.js`, `src/reversed-depth.js`, `src/render-passes.js`, `src/cascaded-shadows.js`, `src/environment.js`, `src/post-steps.js` (with `src/camera-effects.js` and `src/post-mask.js`), `src/splat-renderer.js`, `src/mesh-blend.js`, `src/mesh-volume-pass.js`, `src/user-pass.js` (with `src/user-pass-inputs.js`), `src/fog-shader.js` (with `src/fog-field.js`), `src/line-art.js` and `src/liquid-renderer.js` all route through `GlazeBackend` (with raw-context fallback via `asGlazeBackend` / `backendFor` for standalone callers and test doubles), while `renderer.context` (the same raw context as `renderer.backend.context`) stays available for the remaining helper modules (`bloom-pyramid.js`, `compact-color.js`, `height-parallax-shader.js`, `texture-upload.js`, `texture-update.js`, `replace-textured-parts.js`, `fog-sky-visibility.js`, `normal-map-variance.js`, `draw-counter.js`). No WebGPU backend exists yet; nothing is chosen at start-up.

Slice 1 cleanup moved the shadow, sky, environment background, post, ambient occlusion, blend, geometry, texture and uniform calls inside `src/renderer.js` and `src/clip-planes.js` onto `GlazeBackend`.

Slice 2 added `src/webgpu-device.js` so Glaze's WebGPU backend can acquire and share one `GPUDevice`, coalescing concurrent acquisition, handling `device.lost` invalidation, and keeping 0 B impact on `entry:core`.

Slice 3 (`src/glaze-backend-webgpu.js`, `src/glaze-webgpu-shaders.js`, `src/glaze-webgpu.js`, shipped as `@codepawlhq/crucible/addons/glaze-webgpu`) adds the real-time WebGPU Glaze backend for opaque PBR geometry, directional shadow depth pass with hardware `texture_depth_2d` 3x3 PCF, procedural world sky gradient, point and spot lights, `aces`/`agx`/`neutral`/`standard` view transforms, and 4x MSAA resolve onto the shared `GPUDevice` with 0 B impact on `entry:core`. Headless Chrome 156 on an RTX 3060 (`nvidia ampere`, `validationError: null`, `sharedDeviceOk: true`) measured LDR FLIP against `CrucibleRenderer` (WebGL2): `studio-shadow` 0.0020, `metallic-lights` 0.0020, and `world-sun` 0.0012. Transmissive blends, IBL/HDRI environments, clip planes, float HDR post, and WebGPU/WebGL2 user passes remain follow-up slices behind `supportsWebGpuGlazeScene`.

Slice 4 (`src/glaze-webgpu-environment.js`, `src/glaze-backend-webgpu.js`, `src/glaze-webgpu-shaders.js`) extends the real-time WebGPU Glaze backend with:

- HDRI IBL: float16 equirectangular upload, GGX specular mip chain and box downsampling, 128x128 BRDF LUT viewport pass, 66x32 seam-padded diffuse irradiance grid, bounce approximation, specular anti-aliasing, multiple-scattering gain, and blurred HDR background rendering.
- HDR and FXAA post pass: `rgba16float` 4x MSAA color target resolving to `rgba16float`, followed by a full-screen FXAA luma edge post pass applying view transforms (`aces`, `agx`, `neutral`, `standard`) and 1/2.2 display encoding.
- Alpha `mask` / `blend` and tinted shadows: cutout depth pass, `TranslucentOrder` back-to-front sorted draw runs, and `rgba16float` tinted shadow map with slope depth bias matching WebGL2 `polygonOffset(1, 1)` (`MIN` alpha depth, multiplicative `dst * src` RGB transmittance).
- Runtime parity: dynamic `updateParts(parts)`, camera frustum culling and LOD level selection via indirect `visibleIndices` storage buffer, and `memoryReport()`.

Setup (measured on Windows 11, RTX 3060 `nvidia ampere`, headless Chrome with `--enable-unsafe-webgpu`, `960x540`, `samples: 4`, `hdr: true`, `compactColor: false` so both WebGL2 and WebGPU render to `RGBA16F`, `glError: 0`, `validationError: null`, `sharedDeviceOk: true`, alternating warmup and synced `readPixels` vs `onSubmittedWorkDone` timing):

Default-look reference scenes (LDR FLIP against WebGL2 `CrucibleRenderer`):

| Scene | Mean FLIP | Draw calls (WebGPU) | Triangles |
| --- | --- | --- | --- |
| `shapes` | 0.0015 | 8 | 5,272 |
| `corner` | 0.0013 | 6 | 5,064 |
| `material-row` | 0.0025 | 6 | 39,948 |
| `colonnade` | 0.0017 | 8 | 6,308 |

Non-skinned `bench/runtime` scenes (LDR FLIP, median CPU submit, synced GPU frame time, and GPU memory):

| Scene | Mean FLIP | WebGL2 CPU (ms) | WebGPU CPU (ms) | WebGL2 frame (ms) | WebGPU frame (ms) | WebGPU draws | Triangles | WebGPU memory (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `instanced-objects` | 0.0129 | 0.62 | 0.46 | 1.13 | 3.14 | 4 | 49,848 | 44.72 |
| `large-outdoor` | 0.0025 | 0.83 | 0.60 | 4.82 | 4.06 | 8 | 2,512,530 | 44.93 |
| `many-materials` | 0.0126 | 0.23 | 0.16 | 1.84 | 3.05 | 6 | 925,452 | 44.05 |
| `many-lights` | 0.0064 | 0.16 | 0.12 | 1.31 | 3.06 | 6 | 368,652 | 43.94 |
| `transparency` | 0.0035 | 0.18 | 0.14 | 1.24 | 3.01 | 6 | 288,012 | 51.92 |
| `moving-shadows` | 0.0054 | 0.13 | 0.09 | 0.69 | 2.98 | 4 | 6,012 | 43.93 |
| `large-mesh` | 0.0011 | 0.10 | 0.08 | 0.64 | 2.98 | 4 | 1,046,528 | 71.87 |

Skinning, morphs, clip planes, ambient occlusion, bloom, camera effects, cascaded/local shadows, and user passes remain behind `supportsWebGpuGlazeScene` for later slices.

Slice 5 (`src/glaze-webgpu-deformation.js`, `src/glaze-webgpu-pipelines.js`, `src/glaze-webgpu-resources.js`, `src/glaze-webgpu.js`, `src/glaze-backend-webgpu.js`, `src/glaze-webgpu-shaders.js`, `src/glaze-webgpu-environment.js`, `src/webgpu-device.js`, `bench/runtime/*`) adds:

- GPU skinning and morph targets: `@group(3)` normalized skin influences, per-pose joint palette storage buffers, up to 64 morph targets matching `selectMorphSlots`, cofactor normal matrix transform for non-uniform joint blends, and per-batch deformation pipelines compiled lazily only for deformed batches.
- Slim fragment-side instance lookup and shader specialization: `VertexOutput` carries only `clipPosition`, `worldPosition`, `worldNormal`, flat `instanceId` (plus `textureUv` only when `hasBaseMap` is true); early-outs skip 9-tap shadow sampling when sun lighting/room occlusion is inactive or fragments fall outside shadow bounds; zero-intensity fill lights are skipped.
- Compact HDR targets and hardware GPU timestamps: opportunistic `rg11b10ufloat-renderable` compact HDR color (`34.04-61.98 MB` VRAM across `bench/runtime`) with `depth24plus` main depth, plus `timestamp-query` hardware GPU timing wired into `bench/runtime` (`resetGpuTimer`/`readGpuTimesMs`).
- Static shadow caching, `gltf` tag support, and dirty-tracked uploads: `shadowsDirty` plus light/shadow key caching skips `shadowPass` and `tintShadowPass` on static frames (`instanced-objects` 3 draws, `large-outdoor` 6 draws), `updateParts` skips unchanged instance/skin/morph `writeBuffer` uploads, `SUPPORTED_TAGS` accepts `'gltf'` materials from `parseGltf`, and texture/environment views are cached across frames.
- Start-up backend selection and fallback: `createGlazeRenderer(canvas, parts, { backend: 'auto' | 'webgpu' | 'webgl2', ... })` picks `WebGPUGlazeRenderer` when supported, lazy-imports `CrucibleRenderer` for fallback or explicit `'webgl2'`, and throws actionable errors naming `'webgl2'` on explicit `'webgpu'` failures. Also verified in Chrome with `navigator.gpu` removed (`fellBackToCrucible: true`, `glError: 0`, non-blank output).

Setup (RTX 3060 `nvidia ampere`, Chrome with `--enable-unsafe-webgpu`, `960x540`, `samples: 4`, `hdr: true`, `compactColor: true` defaults plus `compactColor: false` FLIP check, `glError: 0`, `validationError: null`, `sharedDeviceOk: true`, alternating GL/GPU order, 20 warmup + 120 measured pipelined frames ending in one GPU sync, plus `EXT_disjoint_timer_query_webgl2` vs WebGPU `timestamp-query` hardware GPU time):

| Scene | FLIP (rgba16f / rg11b10ufloat) | WebGL2 CPU (ms) | WebGPU CPU (ms) | WebGL2 GPU (ms) | WebGPU GPU (ms) | WebGL2 pipelined (ms) | WebGPU pipelined (ms) | WebGPU draws | Triangles | WebGPU memory (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `instanced-objects` | 0.0129 / 0.0128 | 0.57 | 0.11 | 0.57 | 0.14 | 0.60 | 0.18 | 3 | 49,848 | 34.83 |
| `large-outdoor` | 0.0025 / 0.0025 | 0.74 | 0.17 | 3.34 | 0.55 | 3.49 | 0.61 | 6 | 2,512,530 | 35.05 |
| `many-materials` | 0.0126 / 0.0126 | 0.14 | 0.03 | 1.33 | 0.60 | 1.40 | 0.64 | 4 | 925,452 | 34.16 |
| `many-lights` | 0.0064 / 0.0066 | 0.07 | 0.02 | 0.94 | 0.79 | 1.04 | 0.86 | 4 | 368,652 | 34.05 |
| `transparency` | 0.0035 / 0.0037 | 0.09 | 0.05 | 0.80 | 0.70 | 0.91 | 0.75 | 4 | 288,012 | 42.04 |
| `moving-shadows` | 0.0046 / 0.0046 | 0.05 | 0.03 | 0.32 | 0.34 | 0.34 | 0.44 | 4 | 6,012 | 34.04 |
| `large-mesh` | 0.0011 / 0.0012 | 0.02 | 0.01 | 0.33 | 0.35 | 0.36 | 0.40 | 3 | 1,046,528 | 61.98 |
| `skinned-characters` | 0.0034 / 0.0033 | 0.52 | 0.11 | 1.65 | 0.34 | 1.75 | 0.79 | 308 | 25,884 | 37.70 |

Notes on Slice 5 measurements: WebGPU beats WebGL2 CPU submission on all 8 scenes (up to 5.2x on `instanced-objects`) and beats WebGL2 hardware GPU and pipelined frame time on 6 of 8 scenes (`instanced-objects` 4.1x, `large-outdoor` 6.1x, `many-materials` 2.2x, `many-lights` 1.19x, `transparency` 1.14x, `skinned-characters` 4.9x), while staying within 0.02 ms GPU time (`~0.34 vs ~0.32 ms`) on the lightweight/single-draw scenes `moving-shadows` and `large-mesh`. Clip planes, ambient occlusion, bloom, camera effects, cascaded/local shadows, crowd instancing, and user passes remain behind `supportsWebGpuGlazeScene` for follow-up slices.
