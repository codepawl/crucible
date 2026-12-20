import { lily, center } from './pond-lily.mjs';
import { sphere } from '../../src/geometry.js';
import { normalizeMaterialSnippet } from '../../src/material-snippet.js';
import { mat4, vec3, quat } from 'gl-matrix';
import { bodyMesh, bentLimb, iris, blink, lid, skin as frogSkin, mantle } from './pond-frog.mjs';
export function gardenLife(pool) {
  const parts = [],
    base = mat4.create();
  mat4.translate(base, base, center);
  mat4.rotateY(base, base, -0.72);
  mat4.scale(base, base, [0.00112, 0.00112, 0.00112]);
  const geometry = sphere(24, 14),
    tiny = sphere(10, 6);
  const leaf = [0.104, 0.207, 0.029],
    green = [0.069, 0.16, 0.018],
    lime = [0.155, 0.229, 0.047],
    cream = [0.245, 0.218, 0.12],
    stripe = [0.027, 0.023, 0.009],
    black = [0.003, 0.004, 0.002];
  function add(pos, extent, col, tilt = 0, roughness = 0.46, rotation = null) {
    const matrix = mat4.clone(base);
    mat4.translate(matrix, matrix, pos);
    if (rotation) mat4.multiply(matrix, matrix, mat4.fromQuat(mat4.create(), rotation));
    else mat4.rotateZ(matrix, matrix, tilt);
    mat4.scale(matrix, matrix, extent);
    const material = {
      color: col,
      metallic: 0,
      roughness,
    };
    if ([leaf, green, lime].includes(col)) material.snippet = frogSkin;
    const name = 'reed-frog-' + parts.length;
    const part = {
      name,
      label: name,
      geometry: Math.max(...extent) < 2 ? tiny : geometry,
      matrix,
      material,
      castShadow: true,
    };
    parts.push(part);
    return part;
  }
  function limb(a, b, r, col) {
    const mid = vec3.lerp([], a, b, 0.5),
      axis = vec3.normalize([], vec3.sub([], b, a));
    add(mid, [r, vec3.distance(a, b) / 2 + 0.44 * r, r], col, 0, 0.47, quat.rotationTo([], [0, 1, 0], axis));
  }
  const body = add([0, 0, 0], [1, 1, 1], leaf, 0, 0.49);
  body.geometry = bodyMesh;
  body.material.snippet = mantle;
  const eyes = [],
    globe = sphere(52, 36);
  const throat = add([11, 7.85, 0], [9.1, 3.49, 8.8], cream, 0.18, 0.51);
  for (const k of [-1, 1]) {
    const sweep = (points, col, small = false) => {
      const part = add([0, 0, 0], [1, 1, 1], col, 0, 0.42);
      part.geometry = bentLimb(
        points.map(([x, y, z, r]) => [x, y, k * z, r]),
        small,
      );
    };
    // Fold the shin beneath the thigh and turn the heel forward onto the pad.
    sweep(
      [
        [-17, 8, 4, 0.45],
        [-13, 8.3, 7, 4.5],
        [-9, 8.5, 10, 5.75],
        [-5, 8, 12.2, 5.25],
        [-2.4, 7.4, 13, 3.83],
        [-0.95, 7, 13, 2.34],
        [-0.35, 6.7, 13, 0.08],
      ],
      leaf,
    );
    sweep(
      [
        [-0.7, 7, 12, 0.3],
        [-2.65, 6, 13.2, 2.75],
        [-8, 4.5, 14.1, 3.35],
        [-13.4, 3.6, 14, 2.85],
        [-16, 2.6, 14.5, 1.89],
        [-16.85, 2, 14.85, 0.23],
      ],
      green,
    );
    sweep(
      [
        [-16.8, 2.1, 14, 0.14],
        [-15.5, 1.94, 15.1, 1.42],
        [-12.4, 1.55, 16, 1.31],
        [-9, 1.26, 16.7, 1.27],
        [-7.7, 1.14, 16.8, 0.2],
      ],
      leaf,
    );
    for (const [j, [x, z]] of [
      [-4, 14.6],
      [-2.1, 16],
      [0.2, 18],
      [0.8, 20.7],
      [-2.6, 22],
    ].entries()) {
      const start = 15.8 + j * 0.49;
      sweep(
        [
          [-11, 1.56, 16, 0.12],
          [-9, 1.11, start, 0.62],
          [-6.9, 0.66, start + 0.21 * (z - start), 0.54],
          [(x - 6) / 2, 0.46, z * 0.72 + start * 0.28, 0.41],
          [x, 0.34, z, 0.3],
        ],
        green,
        true,
      );
      add([x, 0.34, z * k], [0.72, 0.38, 0.67], lime);
    }
    sweep(
      [
        [7.5, 10.1, 6, 0.4],
        [6.3, 9, 7.62, 2.74],
        [3.4, 6.4, 10.48, 2.34],
        [2.4, 4.3, 12, 1.96],
        [4.2, 3.48, 13.5, 2.1],
        [7, 3.16, 14.4, 2.08],
        [10.4, 1.7, 14.8, 1.52],
        [12.7, 0.99, 15, 0.76],
        [13.06, 1, 15, 0.12],
      ],
      leaf,
    );
    for (let n = 0; n < 4; n++) {
      const tip = [16 + 2 * Math.sin(n), 0.24, (10.8 + n * 3) * k];
      limb([11, 1, 15 * k], tip, 0.58, cream);
      add(tip, [0.98, 0.42, 0.84], cream);
    }
    add([13, 16.75, 8.8 * k], [4.35, 3.97, 3.69], leaf, 0.07, 0.42);
    for (const [radii, col, shader, rough] of [
      [[3.61, 3.1, 2.64], stripe, null, 0.37],
      [[3.16, 2.79, 2.28], [0.29, 0.162, 0.044], iris, 0.17],
      [[3.25, 2.86, 2.37], green, lid, 0.43],
    ]) {
      const eye = add(
        shader ? [14, 16.98, 11.18 * k] : [13.64, 16.92, 10.5 * k],
        radii,
        col,
        0,
        rough,
        quat.setAxisAngle([], [0, 1, 0], 0.22 * k),
      );
      eye.geometry = globe;
      if (shader) eye.material.snippet = shader;
      eyes.push({
        eye,
        k,
      });
    }
    add([21.62, 14.24, 5.32 * k], [0.58, 0.3, 0.41], stripe, -0.29);
    limb([14, 11.3, 11.42 * k], [19.2, 11.5, 9.52 * k], 0.19, stripe);
    limb([19.2, 11.5, 9.52 * k], [22.7, 11.85, 5.94 * k], 0.17, stripe);
    limb([22.7, 11.85, 5.94 * k], [24.22, 12.05, 0.03 * k], 0.16, stripe);
  }
  const floatPad = lily(parts, pool, throat);
  let seed = 1971;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const g = pool.geometry,
    blades = [];
  for (const [cx, cz, count] of [
    [-0.18, -10.158, 24],
    [-0.145, -10.138, 5],
    [0.121, -10.183, 18],
    [0.08, -10.145, 8],
    [-0.084, -10.119, 2],
  ]) {
    for (let i = 0; i < count; i++) {
      const x = cx + (rand() - 0.5) * 0.064,
        z = cz + (rand() - 0.5) * 0.042;
      if (Math.hypot(x - center[0], z - center[2]) < 0.05 || Math.hypot(x + 0.091, z + 10.172) < 0.029) continue;
      if (((x + 0.039) / 0.243) ** 2 + ((z + 10.152) / 0.15) ** 2 > 0.86) continue;
      for (let j = 0; j < 3; j++) {
        const angle = rand() * 0.65 + j * 2.094,
          radius = 0.0015 + rand() * 0.003;
        const xx = x + radius * 0.75 * Math.cos(angle),
          zz = z - radius * 0.75 * Math.sin(angle);
        const col = Math.round(((xx + 0.039) / 0.486 + 0.5) * 216),
          row = Math.round(((zz + 10.152) / 0.3 + 0.5) * 132);
        const offset = (row * 217 + col) * 3 + 1;
        const matrix = mat4.create();
        mat4.translate(matrix, matrix, [xx, g.positions[offset] + 0.0007, zz]);
        mat4.rotateY(matrix, matrix, angle);
        mat4.rotateZ(matrix, matrix, 0.03 + rand() * 0.24);
        mat4.scale(matrix, matrix, [radius, 0.00043, radius * 0.64]);
        const name = 'duckweed-' + blades.length;
        const part = {
          name,
          label: name,
          matrix,
          geometry: tiny,
          material: {
            metallic: 0,
            roughness: 0.47,
            color: [0.046 + 0.104 * rand(), 0.112 + 0.154 * rand(), 0.011 + 0.025 * rand()],
          },
          castShadow: false,
        };
        blades.push({
          matrix,
          offset,
        });
        parts.push(part);
      }
    }
  }
  return {
    parts,
    seek(t) {
      floatPad(t);
      const closure = blink(t);
      for (const { eye, k } of eyes) {
        const transform = eye.matrix;
        for (let i = 0; i < 3; i++)
          transform[12 + i] -= closure * (0.43 * transform[4 + i] + 0.38 * k * transform[8 + i]);
      }
      for (const { matrix, offset } of blades) {
        let h = g.positions[offset] + 0.0007;
        for (let i = 0; i < 8; i++) h += g.morphTargets[i].positions[offset] * pool.morph.weights[i];
        matrix[13] = h;
      }
    },
  };
}
