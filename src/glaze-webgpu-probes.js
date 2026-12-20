import { createWebGpuEnvironmentResources } from './glaze-webgpu-environment.js';
import { PROBE_UNIFORM_BYTES, packProbeUniforms, probeMapOf } from './glaze-webgpu-probe-wgsl.js';
import { createBufferWithData, gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

// Reflection probes on the WebGPU Glaze renderer (#4363). A probe is the room around a point, traced once into a small
// equirectangular map (src/reflection-probes.js, the material field `environmentProbe`). The WebGL2 renderer prefilters it like an
// environment map and, for the batch that has it, swaps it in for the specular light while the diffuse light stays the scene's.
// This module does the same: it prefilters each probe once, and the renderer draws the batch with a frame bind group whose
// specular texture and probe block are the probe's. A scene without a probe never loads this module.

/** One entry per distinct probe among `parts`, in the order the parts first name them. A probe is identified by its map data, as on WebGL2. */
export function distinctProbeMaps(parts) {
  const byData = new Map();
  for (const part of parts) {
    const probeMap = probeMapOf(part);
    if (probeMap && !byData.has(probeMap.data)) byData.set(probeMap.data, probeMap);
  }
  return [...byData.values()];
}

export class WebGpuProbes {
  /** Prefilters the probe of every part in `parts` (see `distinctProbeMaps`). */
  constructor(device, parts) {
    this.device = device;
    this.entriesByData = new Map();
    for (const probeMap of distinctProbeMaps(parts)) {
      this.entriesByData.set(probeMap.data, this.createEntry(probeMap));
    }
  }

  createEntry(probeMap) {
    const resources = createWebGpuEnvironmentResources(this.device, probeMap, { specularOnly: true });
    const uniformBuffer = createBufferWithData(
      this.device,
      packProbeUniforms(probeMap, resources.levelCount),
      gpuBufferUsageFlags().UNIFORM,
      'glaze-webgpu-probe-uniforms',
      PROBE_UNIFORM_BYTES,
    );
    return { probeMap, resources, specularView: resources.specularView, uniformBuffer };
  }

  /** The prefiltered view and uniform buffer of a probe map, or undefined when the renderer was not built with that probe. */
  entryFor(probeMap) {
    return this.entriesByData.get(probeMap.data);
  }

  get count() {
    return this.entriesByData.size;
  }

  entries() {
    return [...this.entriesByData.values()];
  }

  byteLength() {
    let bytes = 0;
    for (const entry of this.entriesByData.values()) bytes += entry.resources.bytes;
    return bytes;
  }

  dispose() {
    for (const entry of this.entriesByData.values()) {
      entry.resources.dispose();
      entry.uniformBuffer.destroy?.();
    }
    this.entriesByData.clear();
  }
}
