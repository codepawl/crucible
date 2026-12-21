---
section: Features
---
- WebGPU now runs user post-process passes (`installUserPasses`, `postPasses`) through `src/glaze-webgpu-user-pass.js` and the shared GLSL-to-WGSL translator (#4364). It matches WebGL2 across `sceneColor`, `sceneDepth`, `resolution`, `time`, `cameraEye`, `depthAt`, `worldPointAt`, `worldNormalAt`, footprint helpers and `bandLimitedLine`. It also supports `objectSlotAt`, `sceneObjectIds`, `needs` (`normal`, `objectId`, `albedo`, `emission`), `luts`, `objects` and `uniforms`. Multi-pass chaining, `scale`, `offset`, pixel-grid blocks and FXAA run in the same command encoder. The MCP preview runs translatable `postPasses` on WebGPU under `auto` and falls back to WebGL2 when a snippet cannot translate.
