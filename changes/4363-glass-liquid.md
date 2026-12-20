---
section: Features
---
- WebGPU now draws full transmissive glass, liquid and foam parity (#4363). Thick glass bodies render back-face exit passes, nested shells and overlapping refraction layers. Rough glass samples mipmapped scene copies, and `mediumContinues` caps march opaque depth directly. Glass also supports clip planes, reflection probes, `metallicRoughnessMap`, blended opacity, skinning, morphing and vertex colours. Behind-glass additive beams, `throughGlass`, `samples: 1`, `shading: 'light'` and non-HDR frames work on WebGPU. `liquid` and `foam` material tags render with `environment.liquid` and `frame.liquid` optics.
