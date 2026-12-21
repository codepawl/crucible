---
section: Changed
---
- WebGPU support checks now tag permanent specification limits and WebGL2-only API handles with `(WebGPU limit)` or `(WebGL2 only)` (#4350). Zero unported Glaze features remain. The fallback regression guard tracks permanent limits alongside porting issues so total refusals never grow.
