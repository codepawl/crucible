---
section: Features
---
- WebGPU now draws `part.assembly` with `lods` and `shadowLods` (#4363). Both backends apply the assembly offset during culling and LOD selection. WebGPU also runs `part.skin`, `part.morph`, `part.crowd` and `part.assembly` in `resolveCoplanar` depth modes. Depth-peel glass now supports `alphaMode: 'mask'`, `alphaMode: 'blend'`, `heightMap` and `detailNormalMap` within 16 fragment textures.
