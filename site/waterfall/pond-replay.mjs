// Keep the exact post-tonemap pixels. Allocate only on request, with
// bounded array layers and a recoverable allocation failure on small GPUs.
export async function allocateReplay(device, format, dimensions, frames) {
  const [width, height] = dimensions;
  const layers = Math.min(16, device.limits.maxTextureArrayLayers);
  const textures = [];
  const release = () => {
    for (const texture of textures.splice(0)) texture.destroy();
  };
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  try {
    for (let i = 0; i < frames; i += layers) {
      textures.push(device.createTexture({
        size: [width, height, Math.min(frames - i, layers)],
        format,
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
      }));
    }
  } catch (error) {
    release();
    throw error;
  } finally {
    const errors = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
    if (errors.some(Boolean)) {
      release();
      throw new Error('Replay storage unavailable');
    }
  }
  function layer(frame) {
    return { texture: textures[Math.floor(frame / layers)], origin: [0, 0, frame % layers] };
  }
  return {
    release,
    save(encoder, texture, frame) {
      encoder.copyTextureToTexture({ texture }, layer(frame), dimensions);
    },
    show(context, frame) {
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToTexture(layer(frame), { texture: context.getCurrentTexture() }, dimensions);
      device.queue.submit([encoder.finish()]);
    },
  };
}
