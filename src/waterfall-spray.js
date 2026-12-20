import { mat4 } from 'gl-matrix';

// Two staggered rings keep the silhouettes round in a close camera.
const vertices = [[0, 1.25, 0], [0, -1.25, 0]];
const faces = [];
for (let i = 0; i < 5; i++) {
  const angle = i * 2 * Math.PI / 5;
  vertices.push([.894 * Math.cos(angle), .55, .894 * Math.sin(angle)]);
  vertices.push([.894 * Math.cos(angle + Math.PI / 5), -.55, .894 * Math.sin(angle + Math.PI / 5)]);
  const a = 2 + 2 * i;
  const b = 2 + 2 * ((i + 1) % 5);
  faces.push(0, b, a, 1, a + 1, b + 1, a, b, a + 1, b, b + 1, a + 1);
}

// Four phase groups scatter the launch times. The hidden half of each
// orbit returns below the surface, so scrubbing needs no particle history.
export function spray(sources, snippet) {
  const positions = [], normals = [], uvs = [], indices = [];
  const deltas = Array.from({ length: 8 }, () => []);
  let state = 713;
  const random = () => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) / 4294967296);
  for (const { hit: [x, y, z], width } of sources) {
    for (let i = 0; i < 245; i++) {
      const base = positions.length / 3;
      const angle = random() * Math.PI * 2, phase = random() * Math.PI * 2;
      const dx = Math.sin(angle), dz = Math.cos(angle);
      const spread = Math.min(.06, width) * (random() - .5);
      const reach = .004 + .031 * random();
      const height = .004 + .036 * random() ** 3;
      const radius = .00016 + .00065 * random() ** 3;
      for (const [unitX, unitY, unitZ] of vertices) {
        positions.push(x + spread + dx * reach + radius * unitX, y + radius * unitY, z + dz * reach + radius * unitZ);
        normals.push(0, 1, 0);
        uvs.push(y, height);
        deltas.forEach((target, k) => {
          const theta = phase + k % 2 * Math.PI / 2;
          if (k >> 1 === i % 4) target.push(-dx * reach * Math.cos(theta), height * Math.sin(theta), -dz * reach * Math.cos(theta));
          else target.push(0, 0, 0);
        });
      }
      for (const n of faces) indices.push(base + n);
    }
  }
  const geometry = {
    positions: new Float32Array(positions), normals: new Float32Array(normals),
    indices: new Uint32Array(indices), uvs: new Float32Array(uvs),
    morphTargets: deltas.map(data => ({ positions: new Float32Array(data) })),
  };
  const weights = new Float32Array(8);
  const material = { tag: 'unlit', color: [1, 1, 1], metallic: 0, roughness: .25, alphaMode: 'blend', doubleSided: true, snippet };
  const name = 'waterfall-spray';
  const part = { name, label: name, geometry, matrix: mat4.create(), castShadow: false, material, morph: { weights } };
  return { part, seek(t) {
    for (let i = 0; i < 4; i++) {
      const angle = (17 + 4.3 * i) * t;
      weights[2 * i] = Math.cos(angle);
      weights[2 * i + 1] = Math.sin(angle);
    }
  } };
}
