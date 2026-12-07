## Summary across 6 scenes

| Tier | Crucible time (range over scenes) | Blender time (range over scenes) | FLIP, Crucible | FLIP, Blender |
| --- | --- | --- | --- | --- |
| draft (planned name) | 0.56 to 0.95 ms a frame with the pixel read; 0.22 to 0.41 ms queued back to back | 54 to 58 ms a render call | Glaze 0.045 to 0.188 | EEVEE 1 sample 0.042 to 0.563 |
| realtime | 0.83 to 1.31 ms a frame with the pixel read; 0.29 to 0.66 ms queued back to back | 258 to 315 ms a render call | Glaze 0.036 to 0.197 | EEVEE 64 samples 0.042 to 0.563 |
| final (Cook native, 256 samples) | 1.63 to 3.96 ms a sample; 0.63 to 1.19 s for 256 samples with setup | Cycles 5.99 to 23.18 ms a sample; 3.13 to 7.30 s for 256 samples with setup | Cook native 0.019 to 0.081 | Cycles 0.009 to 0.039 |

Final, per-sample speed: Cook native draws a sample 3.7 to 5.9 times faster than Cycles (256 samples, per-scene medians).

Final, equal error, on the 3 noise-limited scenes (lit-interior, spot-area, light-linking), where both engines' relMSE falls roughly as 1/N between 256 and 1024 samples: Cook native needs 6.3 to 10.7 times Cycles' samples (extrapolated from 1024 samples), which is 1.06 to 2.45 times Cycles' time (sampling only) and 0.86 to 1.56 times with setup included.

Bias-limited scenes (no equal-error ratio given; the 1024-sample error is above 0.4 times the 256-sample error, where 1/N gives 0.25): metal (Cook native: 1.09e-3 at 256, 4.41e-4 at 1024); glass (Cook native: 5.65e-3 at 256, 5.14e-3 at 1024); outdoor-hdri (Cook native: 2.97e-4 at 256, 1.45e-4 at 1024).

Cook webgpu draws a sample 3.9 to 5.5 times slower than native (256 samples only, so it gets no equal-error figure); its 256-sample image matches native's (relMSE between the two images 3.99e-4 to 3.50e-2, FLIP between them 0.0096 to 0.0962).

## Per scene

### lit-interior

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.95 ms a frame with the pixel read (0.65 to 1.12); 0.32 ms a frame queued back to back (0.27 to 0.35); first frame 26.8 ms (26.5 to 30.7), 3 of 3 runs usable | 55 ms a render call (53 to 56); Blender's own render time 55 ms (52 to 56), 3 of 3 runs usable | Glaze 0.188 (0.188 to 0.188) enlarged, 0.193 (0.193 to 0.193) at its own 480x270; EEVEE 1 sample 0.563 (0.563 to 0.563) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 1.02 ms a frame with the pixel read (0.98 to 1.03); 0.47 ms a frame queued back to back (0.44 to 0.47); first frame 27.4 ms (26.5 to 28.7), 3 of 3 runs usable | 315 ms a render call (312 to 334); Blender's own render time 314 ms (311 to 334), 3 of 3 runs usable | Glaze 0.197 (0.197 to 0.197); EEVEE 64 samples 0.563 (0.563 to 0.563) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 3.96 ms a sample (3.91 to 4.05); 256 samples take 1.19 s (1.18 to 1.26) with setup, 3 of 3 runs usable | Cycles: 23.18 ms a sample (22.60 to 23.96); 256 samples take 7.30 s (7.15 to 7.52) with setup, 3 of 3 runs usable | Cook native 0.081 (0.081 to 0.081); Cycles 0.039 (0.039 to 0.039) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 15.34 ms a sample (14.27 to 15.43); 256 samples take 4.43 s (4.17 to 4.48) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.080 (0.080 to 0.080) |

Equal error: Cook native needs about 6.3 times the samples of Cycles (1,605 against 256, to reach relMSE 3.18e-3; extrapolated from 1024 samples as 1 over N, which both engines' measured errors support: relMSE 1.94e-2 at 256 samples and 4.98e-3 at 1024, against Cycles' 3.18e-3 at 256 and 7.83e-4 at 1024). It draws a sample 5.92 times faster, so the time to equal error is 1.06 times Cycles' (sampling only) and 0.89 times with setup included (6.3 s against 5.9 s sampling).

Cook webgpu (measured at 256 samples only) draws a sample 3.9 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 3.50e-2, FLIP 0.0962). It runs the same kernel, so no separate equal-error figure is given.

### spot-area

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.64 ms a frame with the pixel read (0.60 to 0.76); 0.25 ms a frame queued back to back (0.24 to 0.27); first frame 26.6 ms (26.3 to 27.5), 3 of 3 runs usable | 54 ms a render call (52 to 59); Blender's own render time 54 ms (52 to 58), 3 of 3 runs usable | Glaze 0.122 (0.122 to 0.122) enlarged, 0.123 (0.123 to 0.123) at its own 480x270; EEVEE 1 sample 0.203 (0.203 to 0.203) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 1.21 ms a frame with the pixel read (0.84 to 1.98); 0.42 ms a frame queued back to back (0.35 to 0.59); first frame 29.1 ms (27.6 to 38.0), 3 of 3 runs usable | 266 ms a render call (259 to 299); Blender's own render time 266 ms (259 to 299), 3 of 3 runs usable | Glaze 0.121 (0.121 to 0.121); EEVEE 64 samples 0.203 (0.203 to 0.203) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 1.77 ms a sample (1.74 to 1.93); 256 samples take 0.63 s (0.62 to 0.67) with setup, 3 of 3 runs usable | Cycles: 8.15 ms a sample (7.82 to 8.15); 256 samples take 3.51 s (3.49 to 3.93) with setup, 3 of 3 runs usable | Cook native 0.022 (0.022 to 0.022); Cycles 0.011 (0.011 to 0.011) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 7.25 ms a sample (7.25 to 7.52); 256 samples take 2.36 s (2.35 to 2.52) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.022 (0.022 to 0.022) |

Equal error: Cook native needs about 6.3 times the samples of Cycles (1,618 against 256, to reach relMSE 1.21e-4; extrapolated from 1024 samples as 1 over N, which both engines' measured errors support: relMSE 6.89e-4 at 256 samples and 1.91e-4 at 1024, against Cycles' 1.21e-4 at 256 and 2.62e-5 at 1024). It draws a sample 4.66 times faster, so the time to equal error is 1.36 times Cycles' (sampling only) and 0.86 times with setup included (2.8 s against 2.1 s sampling).

Cook webgpu (measured at 256 samples only) draws a sample 4.1 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 1.32e-3, FLIP 0.0241). It runs the same kernel, so no separate equal-error figure is given.

### light-linking

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.78 ms a frame with the pixel read (0.66 to 1.20); 0.25 ms a frame queued back to back (0.23 to 0.28); first frame 25.1 ms (24.7 to 30.2), 3 of 3 runs usable | 54 ms a render call (53 to 55); Blender's own render time 54 ms (52 to 55), 3 of 3 runs usable | Glaze 0.102 (0.102 to 0.102) enlarged, 0.105 (0.105 to 0.105) at its own 480x270; EEVEE 1 sample 0.169 (0.169 to 0.169) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 0.88 ms a frame with the pixel read (0.77 to 1.05); 0.37 ms a frame queued back to back (0.34 to 0.44); first frame 25.9 ms (25.7 to 38.4), 3 of 3 runs usable | 308 ms a render call (301 to 321); Blender's own render time 307 ms (301 to 321), 3 of 3 runs usable | Glaze 0.101 (0.101 to 0.101); EEVEE 64 samples 0.169 (0.169 to 0.169) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 2.01 ms a sample (1.90 to 2.03); 256 samples take 0.70 s (0.67 to 0.71) with setup, 3 of 3 runs usable | Cycles: 8.60 ms a sample (8.47 to 8.69); 256 samples take 3.58 s (3.52 to 3.98) with setup, 3 of 3 runs usable | Cook native 0.022 (0.022 to 0.022); Cycles 0.009 (0.009 to 0.009) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 9.18 ms a sample (8.64 to 9.22); 256 samples take 2.90 s (2.70 to 2.90) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.022 (0.022 to 0.022) |

Equal error: Cook native needs about 10.7 times the samples of Cycles (2,730 against 256, to reach relMSE 5.47e-5; extrapolated from 1024 samples as 1 over N, which both engines' measured errors support: relMSE 4.87e-4 at 256 samples and 1.46e-4 at 1024, against Cycles' 5.47e-5 at 256 and 1.17e-5 at 1024). It draws a sample 4.34 times faster, so the time to equal error is 2.45 times Cycles' (sampling only) and 1.56 times with setup included (5.4 s against 2.2 s sampling).

Cook webgpu (measured at 256 samples only) draws a sample 4.6 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 8.88e-4, FLIP 0.0215). It runs the same kernel, so no separate equal-error figure is given.

### metal

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.64 ms a frame with the pixel read (0.61 to 0.95); 0.27 ms a frame queued back to back (0.22 to 0.41); first frame 19.8 ms (19.3 to 31.3), 3 of 3 runs usable | 55 ms a render call (55 to 63); Blender's own render time 55 ms (55 to 63), 3 of 3 runs usable | Glaze 0.154 (0.154 to 0.154) enlarged, 0.160 (0.160 to 0.160) at its own 480x270; EEVEE 1 sample 0.120 (0.120 to 0.120) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 0.88 ms a frame with the pixel read (0.83 to 1.05); 0.35 ms a frame queued back to back (0.35 to 0.58); first frame 22.3 ms (21.9 to 24.3), 3 of 3 runs usable | 269 ms a render call (264 to 271); Blender's own render time 269 ms (264 to 270), 3 of 3 runs usable | Glaze 0.130 (0.130 to 0.130); EEVEE 64 samples 0.121 (0.121 to 0.121) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 2.37 ms a sample (2.25 to 2.40); 256 samples take 0.84 s (0.81 to 0.90) with setup, 3 of 3 runs usable | Cycles: 8.69 ms a sample (8.63 to 9.73); 256 samples take 4.15 s (3.80 to 4.33) with setup, 3 of 3 runs usable | Cook native 0.023 (0.023 to 0.023); Cycles 0.014 (0.014 to 0.014) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 9.71 ms a sample (9.23 to 9.80); 256 samples take 2.91 s (2.77 to 2.96) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.023 (0.023 to 0.023) |

Equal error: Cook native does not reach Cycles' 256-sample error by 1024 samples (error falls slower than 1/N, likely a bias): relMSE 1.09e-3 at 256 samples and 4.41e-4 at 1024, against Cycles' 2.74e-2 at 256 and 2.07e-2 at 1024. No ratio is given.

Cook webgpu (measured at 256 samples only) draws a sample 4.1 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 2.52e-3, FLIP 0.0183). It runs the same kernel, so no separate equal-error figure is given.

### glass

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.91 ms a frame with the pixel read (0.89 to 1.04); 0.41 ms a frame queued back to back (0.36 to 0.42); first frame 285.4 ms (276.1 to 285.6), 3 of 3 runs usable | 56 ms a render call (55 to 74); Blender's own render time 55 ms (55 to 73), 3 of 3 runs usable | Glaze 0.102 (0.102 to 0.102) enlarged, 0.105 (0.105 to 0.105) at its own 480x270; EEVEE 1 sample 0.106 (0.106 to 0.106) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 1.31 ms a frame with the pixel read (1.16 to 1.46); 0.66 ms a frame queued back to back (0.63 to 0.70); first frame 283.2 ms (277.5 to 290.0), 3 of 3 runs usable | 284 ms a render call (276 to 299); Blender's own render time 283 ms (275 to 299), 3 of 3 runs usable | Glaze 0.081 (0.081 to 0.081); EEVEE 64 samples 0.106 (0.106 to 0.106) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 2.26 ms a sample (2.25 to 2.53); 256 samples take 0.81 s (0.80 to 0.90) with setup, 3 of 3 runs usable | Cycles: 10.82 ms a sample (10.47 to 10.86); 256 samples take 4.35 s (4.28 to 4.61) with setup, 3 of 3 runs usable | Cook native 0.035 (0.035 to 0.035); Cycles 0.014 (0.014 to 0.014) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 12.41 ms a sample (11.43 to 14.06); 256 samples take 3.68 s (3.45 to 4.11) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.035 (0.035 to 0.035) |

Equal error: Cook native does not reach Cycles' 256-sample error by 1024 samples (error falls slower than 1/N, likely a bias): relMSE 5.65e-3 at 256 samples and 5.14e-3 at 1024, against Cycles' 4.99e-4 at 256 and 1.21e-4 at 1024. No ratio is given.

Cook webgpu (measured at 256 samples only) draws a sample 5.5 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 1.10e-3, FLIP 0.0146). It runs the same kernel, so no separate equal-error figure is given.

### outdoor-hdri

| Tier | For | Runs on | Trade-off | Crucible measured | Blender equivalent measured | FLIP vs Cycles (lower is better) |
| --- | --- | --- | --- | --- | --- | --- |
| draft (planned name) | A quick look while editing | Glaze, 0.5 render scale, 1 sample, light shading, 8 bit target, coarser level of detail | Aliased edges, no environment lookup, a quarter of the pixels enlarged | 0.56 ms a frame with the pixel read (0.54 to 0.64); 0.22 ms a frame queued back to back (0.20 to 0.22); first frame 25.7 ms (25.0 to 25.9), 3 of 3 runs usable | 58 ms a render call (56 to 58); Blender's own render time 58 ms (56 to 58), 3 of 3 runs usable | Glaze 0.045 (0.045 to 0.045) enlarged, 0.049 (0.049 to 0.049) at its own 480x270; EEVEE 1 sample 0.042 (0.042 to 0.042) |
| realtime | Interactive use | Glaze, default settings | No path-traced global illumination: indirect light is approximate | 0.83 ms a frame with the pixel read (0.80 to 0.94); 0.29 ms a frame queued back to back (0.29 to 0.32); first frame 26.8 ms (26.7 to 26.9), 3 of 3 runs usable | 258 ms a render call (252 to 260); Blender's own render time 258 ms (252 to 259), 3 of 3 runs usable | Glaze 0.036 (0.036 to 0.036); EEVEE 64 samples 0.042 (0.042 to 0.042) |
| realtime-high | Interactive, higher quality | Glaze, 8 samples, finer level of detail; not measured yet | none | none | none | none |
| final | Offline images | Cook native (Vulkan ray queries) | Error against samples is in the equal-error note below | 1.63 ms a sample (1.56 to 1.71); 256 samples take 0.64 s (0.62 to 0.65) with setup, 3 of 3 runs usable | Cycles: 5.99 ms a sample (5.94 to 6.11); 256 samples take 3.13 s (3.09 to 3.34) with setup, 3 of 3 runs usable | Cook native 0.019 (0.019 to 0.019); Cycles 0.010 (0.010 to 0.010) |
| final | Offline images | Cook webgpu (WGSL compute, software BVH) | Slower per sample than native | 7.19 ms a sample (7.17 to 7.21); 256 samples take 2.33 s (2.32 to 2.33) with setup, 3 of 3 runs usable | same Cycles | Cook webgpu 0.019 (0.019 to 0.019) |

Equal error: Cook native does not reach Cycles' 256-sample error by 1024 samples (error falls slower than 1/N, likely a bias): relMSE 2.97e-4 at 256 samples and 1.45e-4 at 1024, against Cycles' 1.67e-4 at 256 and 2.59e-5 at 1024. No ratio is given.

Cook webgpu (measured at 256 samples only) draws a sample 4.4 times slower than native. Its 256-sample image matches native's at equal samples (relMSE between the two images 3.99e-4, FLIP 0.0096). It runs the same kernel, so no separate equal-error figure is given.

Conditions. NVIDIA GeForce RTX 3060, 621.40, 12288 MiB; Blender 5.3.0; Node v24.19.0; Chrome headless on D3D11 (ANGLE); 960 by 540; measured 2026-11-27 on scenes lit-interior, spot-area, light-linking, metal, glass, outdoor-hdri. Idle gate: wait for at most 15% utilisation on 5 polls in a row (max wait 600 s); a run whose utilisation in the 3 s before it was over 30% is contended and left out of medians. 0 of 162 runs were contended. Medians with ranges over up to 3 repetitions, engines interleaved in a rotating order. Reference: Cycles at 4096 samples. Time columns: Glaze is a frame with a pixel read (and queued back to back); EEVEE is the whole render call including scene sync, Blender's own render time beside it; Cook and Cycles are sampling time.

