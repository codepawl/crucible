---
section: Features
---
- Add a shared GLSL ES 3.00 to WGSL translator (`src/glaze-webgpu-glsl-to-wgsl.js`) and port `material.snippet` to WebGPU (`src/glaze-webgpu-material-snippet.js`). WebGPU runs `materialHook`, `waterHook`, `snippetMask`, `uniforms`, `gl_FragCoord` and `discard` across beauty, shadow, object ID and built-in passes (#4363).
