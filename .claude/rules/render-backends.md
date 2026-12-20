---
paths:
  - "src/renderer*"
  - "src/glaze-*"
  - "src/webgpu-*"
  - "src/*shader*"
  - "src/render-*"
  - "src/post-*"
  - "src/frame-*"
---

# WebGPU and WebGL2 stay in sync

These load only when you touch render code. AGENTS.md still applies. WebGPU is the default renderer and WebGL2 is the backup; neither falls behind ([CONTRIBUTING.md](../../CONTRIBUTING.md#webgpu-and-webgl2-stay-in-sync)).

- A change to render code works on both backends, or it adds a refusal to `src/glaze-webgpu-support.js` that ends with the number of the issue that ports it. Keep the fallback list from growing and link each reason to an open issue.
- Run `npm run parity:backends` on a GPU and paste its table in the pull request. A supported scene above a mean LDR FLIP of 0.02 at 960x540 is a bug: fix it or refuse the scene with an issue.
- A scene or page switches to WebGPU by default only at 0.02 or less and after the maintainer has looked at the side-by-side picture in `artifacts/backend-parity/`.
- Say in the pull request which scenes moved from WebGL2 only to supported.
