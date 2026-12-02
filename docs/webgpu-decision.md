# WebGPU decision (issue #56)

Decision: wait. WebGL2 stays the only backend of the real-time renderer; the offline path tracer runs on the GPU through WebGL2 too (see the update below). Revisit when a feature needs compute and the CPU path has been measured as the bottleneck, not before.

## Update for the offline path tracer (issue #302)

The trigger named below ("a feature measured as too slow on the CPU") was met by the path tracer, so it got a GPU backend. Choice: **WebGL2 fragment shader, not WebGPU compute**, for an offline-only tracer. The real-time renderer is unchanged: WebGL2 only, no WebGPU backend.

Why WebGL2 fragment (measured on this machine, 2026-11-03, RTX 3060 shared with other sessions, Chrome with ANGLE on Direct3D 11, headless):

- It reached the target without compute. The 1920 by 1080 still of `tests/fixtures/demo-room.recipe.json` (181,708 triangles, 64 samples, 8 bounces, the 8-thread CPU tracer took 585.9 s) took 58.15 s end to end on the GPU (`seconds` 58.15, `tracedSeconds` 40.67, `compileSeconds` 10.32, warm shader cache; the rest is the BVH build and the denoiser).
- The same kernel, in the same random-number order as the CPU tracer, gives the same picture: GPU against CPU FLIP (LDR, mean) was 0.0001 to 0.0018 on all 16 path tracer reference scenes at 480 by 270 and 32 samples (measured; `bench/reference/gpu-compare.mjs` and `flip-compare.py`). Float32 against float64 and a 24-bit random value are the only differences.
- On those 16 scenes the GPU tracer took 0.5 to 1.8 s against 1.6 to 9.0 s for the CPU tracer on 8 threads, both including the denoiser (measured).
- It needs no new API surface: WebGL2 is what the job pages already use, `EXT_color_buffer_float` and `EXT_float_blend` are present on the RTX 3060 in headless Chrome, and a page without them falls back to the CPU tracer by choosing `backend: "cpu"` (the default).
- Cost: the kernel takes 13 to 30 s to compile on ANGLE's Direct3D 11 backend (the first version, with one copy of the traversal for every light type, did not finish in 4 minutes). It compiles once per page and is reused by later stills. Keeping a single copy of the shadow-ray traversal (shadow rays are recorded and traced after each light sample) is what made it compile.

Not built: a WGSL compute version. It was not needed to meet the target, and the open questions that made WebGPU attractive (storage buffers for the BVH, no texture size limits, subgroup tricks) did not block the fragment path: the scene tables fit in 2048-wide float textures (the demo room is 1.6 million triangle texels, 800 rows). This is a decision on what was measured, not a measurement of WebGPU compute: a compute path could be faster per ray, and it was not run. If the compile time or the texture-table limits become the bottleneck, the packing in `src/path-tracer-gpu-pack.js` is the part that would move to storage buffers.

Each claim carries a tag: **measured** (run on this machine on 2026-10-31), **inferred** (follows from a measurement or a source) or **guessed** (an estimate nobody ran).

Machine: Windows 11, RTX 3060 12 GB (shared with other jobs, 24 to 100 percent busy during runs), Chrome 156.0.8078.74, Playwright headless, 960 by 540, 4 MSAA samples, empty profile per run. The spike lives in gitignored `artifacts/webgpu/` and is not merged.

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

## Spike for the path tracer: WGSL compute against the WebGL2 kernel (issue #625, 2026-11-08)

The question the first update left open: is a WGSL compute path tracer faster per path than the WebGL2 fragment kernel, and how long does it compile. The spike is `bench/webgpu-tracer/` (not in `src/`, no package export): `kernel.js` is `src/path-tracer-gpu-shader.js` ported to one WGSL megakernel (one invocation traces one pixel's whole path for one sample), `harness.js` and `run.mjs` time it and the shipped WebGL2 kernel on the same scene, `compare.sh` alternates them, `flip.py` scores the pictures.

What the kernel covers: BVH traversal and triangle tests in storage buffers (the same packed tables as the textures, bound as is), the atlas for colour, normal, surface and emissive maps, diffuse, GGX metal, clearcoat and glass, sun, point, spot and area lights with shadow rays, the environment map with importance sampling, 8 bounces, Russian roulette, and the same PCG and hash random numbers in the same order. Left out: fog, subsurface and the texel bake entry point (the demo room uses none of them). It is a megakernel; the wavefront variant (extend, shade, shadow) was not built (see "Not measured").

Setup (measured): `tests/fixtures/demo-room.recipe.json`, 181,708 triangles, 1920 by 1080, 64 samples, 8 bounces, seed 0, firefly clamp 20, no denoiser, headless Chrome 156 with no WebGPU flags, RTX 3060 (adapter `nvidia ampere`; WebGL2 through ANGLE on Direct3D 11), served from localhost, every trace its own `gpu-lock` job, the two backends alternated. The GPU was shared with other sessions (the card sat at 20 to 96 percent use during runs), so the spread below is mostly load. Time is the trace only: BVH build and tone mapping are outside both; WebGL2 time includes its texture upload and readback, WGSL time excludes its buffer upload (0.12 to 0.14 s, under 2 percent) and includes the readback. The WebGL2 number is a second, warm call in the same page, because the first call includes the compile.

| | WebGL2 fragment | WGSL megakernel |
| --- | --- | --- |
| Trace seconds, 4 runs | 15.4, 15.4, 15.6, 16.3 | 8.2, 12.5, 13.0, 17.6 |
| Paths per second (132.7 million paths) | 8.1 to 8.6 million | 7.5 to 16.3 million, median 10.4 million |
| Compile seconds, cold profile (first run) | 19.5 (14.0 in the 480 by 270 check) | 0.75 (1.3 in the 480 by 270 check) |
| Compile seconds, warm profile (runs 2 to 4) | 0.014 to 0.016 | 0.004 to 0.006 |
| Mean FLIP (LDR) against the WebGL2 picture | 0 (same render twice) | 0.0035 at 1080p and 64 samples, 0.0041 at 480 by 270 and 4 samples |

Every row is measured. The cold compile is one sample per backend per size, taken with a fresh Chrome profile; the warm numbers are the profile's disk cache and say nothing about a first visit. The WGSL kernel took `createComputePipelineAsync` 0.75 s cold; a second identical pipeline in the same page took 2 ms (in-process cache).

What this says:

- On the quietest run the megakernel traced 1.9 times as many paths per second as the WebGL2 kernel (8.2 s against 15.4 s), and on the most loaded run it was 1.14 times as slow (17.6 s against 15.4 s). The medians are 12.8 s and 15.5 s, about 1.2 times (measured, load-limited). Whether the quiet-card gap of 1.9 times is the real one needs a card with nothing else on it (guessed; the per-sample time of the quietest run was 0.125 s against 0.29 s of the loudest).
- The compile cost is the clear win: 0.75 s against 19.5 s cold, 26 times less (measured; one sample each, a compile of 13 to 30 s on ANGLE was already known from the first update). The WGSL kernel needed no change to compile fast: it keeps the single shadow-ray traversal, and Dawn on Direct3D 12 builds a megakernel of this size without the minutes ANGLE spends on the unrolled GLSL (inferred).
- The picture is the same scene: FLIP 0.0035 against the WebGL2 output, inside the 0.005 bar the issue sets, with no restricted feature set needed, because the demo room uses only features the kernel covers (measured). The small remainder is float arithmetic order and fast-math differences (inferred).
- Both backends are far under the 40.67 s of the first update at the same size and samples. That number was end to end with the BVH build and the machine in another state, so this run does not show a regression or a gain against it (measured now; the earlier gap is unexplained).
- The 8 storage buffers the kernel binds equal the default `maxStorageBuffersPerShaderStage`, so the scene tables fit with no limit request; the 1080p accumulation buffer is 132.7 MB, just under the 134.2 MB default `maxStorageBufferBindingSize` (measured; the spike asks for larger limits and a real backend should keep the planes in separate buffers).

Go or no-go: **go, for an offline WebGPU tracer backend behind `navigator.gpu`, with WebGL2 kept as the fallback.** Basis: it matches the picture within the issue's FLIP bar, compiles in under a second instead of 14 to 20, and traces about 1.2 times as many paths per second at the median of 4 runs (1.9 times on the quietest, 0.88 times on the most loaded; all measured). The speed gain alone is modest, so the case for a backend rests on the compile time and on the wavefront work the issue wants (shading sorted by material, reservoirs), which this megakernel cannot show and no measurement here supports yet (guessed). The issue's own bar for a go on speed, "traces in less than 40.67 s", is met by both kernels now.

Not measured: the wavefront variant (extend, shade, shadow kernels with sorted shading), which is where a larger gain would have to come from; the 16 path tracer reference scenes (only the demo room and a 480 by 270 check of it were scored); the volume and subsurface features; adapters other than the RTX 3060 and Chrome other than 156; a quiet card; WebGPU timestamp queries (the times are wall clock around `onSubmittedWorkDone`).

## The WebGPU path tracer backend (issue #625, 2026-11-09)

The spike's go was built: `backend: 'webgpu'` runs `src/path-tracer-webgpu.js` (host) and `src/path-tracer-webgpu-kernel.js` (WGSL), loaded only for that backend. The spike's megakernel is the production default; a wavefront version of the same maths was built and measured, and it lost.

Two kernels share one prelude (traversal, hits, materials, light sampling, random numbers, in the order of the GLSL kernel). The megakernel traces a pixel's whole path in one invocation. The wavefront keeps path state in a storage buffer (9 vec4 per path) and runs `generatePaths`, then per bounce `extendPaths` (closest hit, sky on a miss), optionally a material histogram, scan and scatter that sort the hits by material, `shadePaths` (emission, features, one shadow record per emitter, next direction), `shadowPaths` (any hit), then `resolvePaths`. Paths are numbered in 8 by 8 pixel blocks so a workgroup looks at neighbouring pixels, and the image is traced in tiles of at most 524,288 paths so the state stays under 128 MB. Random numbers are drawn in the megakernel's order, so both kernels give the same picture (FLIP 0.0035 against WebGL2 at 1080p and 64 samples for each).

Setup (measured): the demo room at 1920 by 1080, 64 samples, 8 bounces, no denoiser, headless Chrome 156, RTX 3060 shared with other sessions, each trace its own `gpu-lock` job, the three variants alternated 3 times by `bench/webgpu-tracer/compare.sh`. Time is the second, warm call (upload, trace and readback).

| | WebGL2 fragment | WGSL megakernel | WGSL wavefront |
| --- | --- | --- | --- |
| Trace seconds, 3 alternating runs | 15.20, 15.24, 15.24 | 7.96, 8.32, 8.51 | 17.30, 17.62, 18.12 |
| Paths per second | 8.7 million | 15.6 to 16.7 million | 7.3 to 7.7 million |
| Compile seconds, first run (fresh profile) | 29.1 | 0.47 | 0.22 |
| Compile seconds, later runs | 0.01 to 0.02 | 0.00 to 0.01 | 0.01 to 0.02 |

The megakernel traces the demo room 1.8 to 1.9 times as fast as the WebGL2 kernel in the same session and compiles 60 times faster cold; the wavefront is 1.1 to 1.2 times slower than WebGL2 and 2.1 times slower than the megakernel (all measured).

Why the wavefront loses here (GPU timestamp queries per kernel on the wavefront, two samples at 1080p, from a throwaway hook that is not in the repo; measured): unsorted, `extendPaths` took 0.11 s a sample, `shadePaths` 0.02 s and `shadowPaths` 0.13 s, 0.26 s in all, against 0.20 s for the whole megakernel sample. The demo room is bound by BVH traversal, not by shading, and splitting the path adds a pass over all paths per bounce and loses the megakernel's ray coherence between a hit and its shadow rays. Sorting hits by material made `shadePaths` slower, not faster (0.033 against 0.021 s a sample, plus 0.007 s to scatter), because the sort scatters neighbouring pixels and the room has few, cheap materials (measured). The wavefront would pay off where shading is divergent and expensive, which no reference scene measured here is (guessed). It stays as `kernel: 'wavefront'` of `traceOnWebGpu` (with `sortByMaterial`) for that work and for the real-time passes the issue names; it is not reachable through `renderPathTracedImage` options, and the default is the megakernel.

The 16 path tracer reference scenes at 480 by 270, 32 samples, no denoiser, FLIP (LDR) of `webgpu` against `gpu` (`bench/reference/gpu-compare.mjs --backend webgpu`; measured):

| Scene | FLIP | Scene | FLIP |
| --- | --- | --- | --- |
| `brick-flat` | 0.0015 | `lit-interior` | 0.0001 |
| `brick-graph` | 0.0017 | `long-street` | 0.0000 |
| `brick-room` | 0.0005 | `material-spheres` | 0.0016 |
| `brushed-film` | 0.0015 | `metal` | 0.0016 |
| `car-paint` | 0.0015 | `outdoor-hdri` | 0.0017 |
| `character` | 0.0019 | `spot-area` | 0.0000 |
| `foliage` | 0.0019 | `light-linking` | 0.0000 |
| `glass` | 0.0017 | `fog` | not supported |

Fifteen scenes are within 0.002 (the bar is 0.005). `fog` uses volume fog, which the WGSL kernel does not trace: `traceOnWebGpu` throws `The WebGPU path tracer does not trace volume fog yet. Use backend "gpu" for this scene.` and the same for subsurface scattering (no reference scene uses it). Neither is ported and neither is hidden: a caller falls back to `gpu`. Not done: fog and subsurface in WGSL, the texel bake and the GPU bake on WebGPU, hardware ray queries for the native package, a run on another adapter or browser, and the shading-sorted path on a scene with many expensive materials.

Without `navigator.gpu`, or with no adapter, the backend throws and names `gpu` and `cpu`; the MCP `cpu` runtime has neither. No default backend changed.

## The Glaze backend boundary (issue #901)

`src/glaze-backend.js` names what the real-time renderer asks of a graphics API: create buffers and vertex arrays, multisample/resolve targets and auxiliary multisample colour attachments, single-sample colour/depth framebuffer targets and 2D/3D/array/half-float/data textures, upgrade depth stores to 32-bit float, start/finish/compile programs, set uniforms and vertex attributes, bind texture units and mipmaps, draw indexed/instanced or fullscreen passes and texture levels, resolve MSAA, copy depth and framebuffers, control render state/winding/clip-control/depth-clear, query extensions and read pixels or integer textures. `src/glaze-backend-webgl2.js` is the only implementation and issues the calls the renderer and addons made themselves before, in the same order. `CrucibleRenderer` (`src/renderer.js`, including shadow, sky, environment background, ambient occlusion, post, blend, texture, buffer and uniform calls), `src/clip-planes.js`, `src/float-output.js`, `src/reversed-depth.js`, `src/render-passes.js`, `src/cascaded-shadows.js`, `src/environment.js`, `src/post-steps.js` (with `src/camera-effects.js` and `src/post-mask.js`), `src/splat-renderer.js`, `src/mesh-blend.js`, `src/mesh-volume-pass.js`, `src/user-pass.js` (with `src/user-pass-inputs.js`), `src/gaussian-splats.js`, `src/fog-shader.js` (with `src/fog-field.js`), `src/line-art.js` and `src/liquid-renderer.js` all route through `GlazeBackend` (with raw-context fallback via `asGlazeBackend` / `backendFor` for standalone callers and test doubles), while `renderer.context` (the same raw context as `renderer.backend.context`) stays available for the remaining helper modules (`bloom-pyramid.js`, `compact-color.js`, `height-parallax-shader.js`, `texture-upload.js`, `texture-update.js`, `replace-textured-parts.js`, `fog-sky-visibility.js`, `normal-map-variance.js`, `draw-counter.js`). No WebGPU backend exists yet; nothing is chosen at start-up.

Slice 1 cleanup moved the shadow, sky, environment background, post, ambient occlusion, blend, geometry, texture and uniform calls inside `src/renderer.js` and `src/clip-planes.js` onto `GlazeBackend`.

Slice 2 extracted `src/webgpu-device.js` from `src/path-tracer-webgpu.js` so Glaze's upcoming WebGPU backend and Cook's WebGPU path tracer acquire and share one `GPUDevice`, coalescing concurrent acquisition, handling `device.lost` invalidation, and keeping 0 B impact on `entry:core`.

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
