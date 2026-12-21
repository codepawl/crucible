---
section: Features
---
- WebGPU now draws `environment.volumeFog`, `environment.localVolumes` and `frame.volumeExplosion` (#4363). Volume fog supports 2D height and flow fields (`setFogField`), detail octaves, warp and contrast. It also supports 8-light chord integrals, multi-scatter sun transmittance, mipmapped glow, `skyOpenness` and 3D `fogSkyVisibility`. Local volumes support overlapping boxes and spheres, 3D grids, blackbody and ramp emission and velocity motion blur. They also support cloud banks, closed mesh volumes (`fit: 'mesh'`), `lightsScene` fire lights, pre-bloom compositing, surface shadows and blur. Volume shaders load lazily so non-volume scenes stay unaffected.
