import { spawn } from 'node:child_process';

export async function startServer(port) {
  const server = spawn(process.execPath, ['tests/helpers/vite-dev-server.mjs', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The dev server did not start.')), 30000);
    server.stdout.on('data', (data) => {
      if (/ready in/.test(data.toString())) {
        clearTimeout(timeout);
        resolve();
      }
    });
    server.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`The dev server exited ${code}.`));
    });
  });
  return server;
}

// Bakes a closed room on both backends and returns GPU light divided by CPU light, summed over every texel of every part.
export async function bakeRoomOnBothBackends(material) {
  const { box } = await import('/src/geometry.js');
  const { bakeLightmapsAsync } = await import('/src/light-bake-gpu.js');
  const cube = box(0, 1);
  const placed = (name, translation, scale, color) => ({
    name,
    geometry: cube,
    matrix: new Float32Array([scale[0], 0, 0, 0, 0, scale[1], 0, 0, 0, 0, scale[2], 0, translation[0], translation[1], translation[2], 1]),
    material: { tag: 'surface', metallic: 0, emission: 0, color, ...material },
  });
  const parts = [
    placed('floor', [0, -0.05, 0], [4, 0.1, 4], [0.45, 0.32, 0.22]),
    placed('ceiling', [0, 2.55, 0], [4, 0.1, 4], [0.7, 0.68, 0.62]),
    placed('back', [0, 1.25, -2.05], [4, 2.7, 0.1], [0.7, 0.68, 0.62]),
    placed('front', [0, 1.25, 2.05], [4, 2.7, 0.1], [0.7, 0.68, 0.62]),
    placed('left', [-2.05, 1.25, 0], [0.1, 2.7, 4], [0.55, 0.25, 0.2]),
    placed('right', [2.05, 1.25, 0], [0.1, 2.7, 4], [0.2, 0.35, 0.5]),
  ];
  const lighting = { pointLights: [{ position: [0, 2, -0.3], color: [1, 0.9, 0.75], intensity: 8, radius: 0.05, castShadow: true }], keyColor: [0, 0, 0], lightDirection: [0, 1, 0] };
  const options = { samples: 256, bounces: 3, texelsPerUnit: 6 };
  const radianceOf = (part) => {
    const texture = part.material.lightMap ?? part.material.emissiveMap;
    const peak = part.material.lightMap ? part.material.lightMapScale : part.material.emission;
    const bytes = texture.image.data;
    let sum = 0;
    for (let texel = 0; texel < bytes.length / 4; texel++) {
      for (let channel = 0; channel < 3; channel++) {
        const encoded = bytes[texel * 4 + channel] / 255;
        sum += (encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4) * peak;
      }
    }
    return sum;
  };
  const total = (baked) => baked.parts.reduce((sum, part) => sum + radianceOf(part), 0);
  const cpu = await bakeLightmapsAsync(parts, lighting, { ...options, backend: 'cpu' });
  const gpu = await bakeLightmapsAsync(parts, lighting, { ...options, backend: 'gpu' });
  return total(gpu) / total(cpu);
}
