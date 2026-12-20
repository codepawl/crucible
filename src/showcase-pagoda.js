// Real-time shading shared by the interactive scene and the deterministic frame exporter.
import { createImage, linearToSrgbByte } from './material-texture-kit.js';
import './view-transform-shader.js';
import { box, icoSphere } from './geometry.js';
// A small 2D colour lookup. Its UVs interpolate sky and sun energy separately.
function irradiance() {
  const size = 64,
    rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sky = x / (size - 1),
        warm = y / (size - 1);
      for (let k = 0; k < 3; k++)
        rgba[4 * (size * y + x) + k] = linearToSrgbByte(sky * [0.24, 0.285, 0.37][k] + warm * [0.73, 0.41, 0.17][k]);
    }
  return { image: createImage(rgba, size, size), colorSpace: 'srgb', wrapS: 33071, wrapT: 33071, minFilter: 9729, magFilter: 9729 };
}
function shade(parts, data, manifest) {
  const lightMap = irradiance(),
    seen = new Set();
  for (const part of parts) {
    const original = part.material,
      name = original.name,
      key = part.label + '|' + name;
    const entry = manifest[key];
    const material = (part.material = { ...original });
    const tint = (...rgb) => (material.color = original.color.map((v, k) => v * rgb[k]));
    if (entry) {
      const [offset, count] = entry;
      if (part.geometry.positions.length !== count * 3) throw Error('Stale lighting data for ' + key);
      const skyVisibility = new Float32Array(count),
        lightUvs = new Float32Array(2 * count);
      for (let j = 0; j < count; j++) {
        const sky = data[offset + 2 * j] / 255,
          warm = data[offset + 2 * j + 1] / 255;
        skyVisibility[j] = Math.min(1, 0.27 + 1.14 * sky);
        lightUvs[j * 2] = (0.5 + 63 * sky) / 64;
        lightUvs[j * 2 + 1] = (0.5 + 63 * warm) / 64;
      }
      part.geometry = { ...part.geometry, lightUvs, skyVisibility };
      Object.assign(material, { lightMap, lightMapScale: 0.83 });
      seen.add(key);
    }
    if (name === 'paving') {
      tint(1.17, 1, 0.86);
      material.roughness = 0.73;
      material.normalScale = [1.12, 1.12];
      delete material.metallicRoughnessMap;
      // Soften the chipped edges on the low-detail stones, preserving steps and drainage.
      const { positions, normals } = part.geometry;
      for (let i = 0; i < positions.length; i += 3) {
        if (Math.abs(positions[i + 1]) > 0.026 || positions[i + 2] < -9.5 || normals[i + 1] < 0.5) continue;
        positions[i + 1] *= 0.62;
        const y = normals[i + 1] / 0.62,
          len = Math.hypot(normals[i], y, normals[i + 2]);
        normals[i] /= len;
        normals[i + 1] = y / len;
        normals[i + 2] /= len;
      }
    }
    if (name === 'tile') {
      tint(0.94, 1, 1.08);
      material.roughness = 0.73;
      material.metallic = 0.13;
      material.normalScale = [0.28, 0.28];
      delete material.metallicRoughnessMap;
    }
    if (name === 'tile' && part.label.startsWith('gate')) {
      material.roughness = 1;
      material.metallic = 0;
      material.color = original.color.map((v) => v * 0.36);
    }
    if (/^(treeLine|ridge)/.test(part.label)) part.castShadow = false;
    if (name === 'leaf') {
      material.roughness = 0.94;
      if (/^(treeLine|ridge)/.test(part.label)) {
        tint(2.1, 1.6, 1.3);
        material.emission = part.label.startsWith('ridge') ? 0.043 : 0.068;
        material.emissiveColor = [1, 0.63, 0.32];
      } else {
        tint(1.5, 1.4, 0.63);
        if (/^(mapleSlope|ravine)/.test(part.label)) {
          material.emission = 0.011;
          material.emissiveColor = [1, 0.89, 0.18];
        }
      }
    }
    if (name === 'wood' || name === 'oak') tint(1.05, 1, 0.99);
    if (name === 'paper') tint(1.05, 1, 0.94);
    if (/^sign/.test(name)) material.emission *= 1.55;
    if (name === 'glow') {
      part.castShadow = false;
      material.emissiveColor = [1, 0.68, 0.27];
      material.emission = 0.41;
      material.alphaMode = 'add';
      material.opacity = 0.13;
    }
  }
}
// Three reusable crowns. Modelled lobes form the interior, leaf sprays break the silhouette.
function seed(n) {
  return () => (n = (Math.imul(1664525, n) + 1013904223) >>> 0) / 4294967296;
}
const { sin, cos, sqrt } = Math;
function crown(id) {
  const rand = seed(36 + id * 720),
    positions = [],
    n = [],
    colors = [],
    ix = [];
  const unit = icoSphere(0);
  for (let j = 0; j < 31; j++) {
    const a = j * 2.39996,
      h = (j + 0.35) / 31,
      r = sqrt(1 - h * h) * 0.76;
    const u = r * cos(a),
      v = h * 0.89 - 0.24,
      w = r * sin(a),
      size = 0.22 + 0.18 * rand();
    const base = positions.length / 3,
      col = 0.62 + rand() * 0.44;
    for (let k = 0; k < unit.positions.length; k += 3) {
      const x = unit.positions[k],
        y = unit.positions[k + 1],
        z = unit.positions[k + 2];
      positions.push(u + x * size, v + y * size * 0.83, w + z * size);
      n.push(x, y, z);
      const g = col * (0.31 + 0.32 * h + 0.19 * y);
      colors.push(g * 0.68, g, g * 0.51);
    }
    for (const t of unit.indices) ix.push(base + t);
    for (let k = 0; k < 27; k++) {
      const phi = rand() * 6.283,
        dy = rand() * 1.4 - 0.4,
        rr = sqrt(1 - dy * dy);
      const x = u + size * rr * cos(phi),
        y = v + size * dy,
        z = w + size * rr * sin(phi);
      const radius = 0.014 + 0.05 * rand(),
        angle = rand() * 6.28,
        start = positions.length / 3;
      positions.push(
        x - radius * cos(angle),
        y,
        z - radius * sin(angle),
        x + radius * cos(angle),
        y + 0.012,
        z + radius * sin(angle),
        x + 0.014,
        y + radius * (0.52 + rand()),
        z + 0.02,
      );
      const shade = (0.34 + rand() * 0.54) * (0.36 + h * 0.64),
        gold = h > 0.76 && dy > 0.36 && rand() > 0.49 ? 0.46 + rand() * 1.9 : 0;
      for (let t = 0; t < 3; t++) {
        n.push(rr * cos(phi), dy, rr * sin(phi));
        colors.push(shade * 0.85 + gold * 3.6, shade + gold * 1.9, shade * 0.5 + gold * 0.28);
      }
      ix.push(start, start + 1, start + 2);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(n),
    colors: new Float32Array(colors),
    indices: new Uint32Array(ix),
  };
}
function hillside(parts) {
  const rand = seed(617),
    canopies = [0, 1, 2].map(crown);
  const survivors = parts.filter(
    (part) => !/^(treeLine|ridge-|mapleSlope|slope-)/.test(part.name) && !/^(treeLine|ridge-|mapleSlope|ravine-[567])/.test(part.label),
  );
  const bands = [
    // distance, relative skyline height, scattered light, leaf tint
    [122, 0.242, [0.069, 0.064, 0.044], [0.113, 0.14, 0.095]],
    [111, 0.232, [0.058, 0.059, 0.044], [0.102, 0.135, 0.098]],
    [103, 0.217, [0.045, 0.05, 0.039], [0.102, 0.125, 0.093]],
    [94, 0.202, [0.033, 0.039, 0.029], [0.089, 0.114, 0.078]],
    [86, 0.184, [0.024, 0.03, 0.018], [0.084, 0.116, 0.061]],
    [80, 0.158, [0.016, 0.022, 0.01], [0.11, 0.15, 0.063]],
    [76, 0.139, [0.009, 0.014, 0.006], [0.103, 0.14, 0.045]],
    [73, 0.119, [0.006, 0.011, 0.003], [0.095, 0.14, 0.045]],
  ];
  let id = 0;
  for (const [j, [depth, line, haze, colour]] of bands.entries()) {
    for (let i = -9; i <= 21; i++) {
      const x = (i + rand() * 0.6) * 0.014,
        top =
          line +
          0.006 * sin(i * 0.78 + j * 1.47) +
          0.003 * cos(i * 0.29 + j) +
          0.005 * (rand() - 0.5) -
          0.021 * Math.max(0, x - 0.084) * 6;
      for (let row = 0; row < 2; row++) {
        const distance = depth + rand() * 3.1 - row * 2.4,
          scale = distance * (0.01 + rand() * 0.007),
          h = scale * (1.08 + 0.39 * rand());
        const a = rand() * 6.28,
          b = cos(a),
          t = sin(a);
        const matrix = new Float32Array([
          scale * b,
          0,
          -scale * t,
          0,
          0,
          h,
          0,
          0,
          scale * t,
          0,
          scale * b,
          0,
          distance * x,
          1.6 + distance * (top - row * 0.016) - h * 0.94,
          5 - distance,
          1,
        ]);
        const tint = 0.7 + 0.35 * rand();
        const name = 'Crown-' + id++;
        survivors.push({
          name,
          label: name,
          geometry: canopies[id % 3],
          matrix,
          castShadow: false,
          material: {
            tag: 'unlit',
            color: colour.map((v) => v * tint * 0.4),
            metallic: 0,
            roughness: 1,
            doubleSided: true,
            emission: 1,
            emissiveColor: haze.map((v, k) => v * (k === 2 ? 1 : 0.85)),
          },
        });
      }
    }
  }
  return survivors;
}

const flags = [
  [1.69, 4.4, -14.99, 6.6, 27.72, -0.13],
  [1.22, 4.613, -38.35, 5.84, 16.32, -0.08],
  [-0.35, 6.773, -13.6, 2.42, 6.4, 0],
];
export function prepare(parts, { irradiance }, bytes) {
  shade(parts, bytes, irradiance.manifest);
  const lightFlags = flags.map(([x, y, z, w, length, a], i) => {
    const cosine = Math.cos(a),
      sine = Math.sin(a);
    return {
      name: 'flag' + i,
      geometry: box(0, 1),
      matrix: new Float32Array([w * cosine, 0, -w * sine, 0, 0, 0.06, 0, 0, length * sine, 0, length * cosine, 0, x, y, z, 1]),
      material: { color: [0, 0, 0], metallic: 0, roughness: 1 },
      shadowOnly: true,
    };
  });
  const visible = hillside(parts);
  // A wider view sees beneath the eaves on both sides of the portrait street.
  lightFlags.push({
    name: 'Street foundations',
    geometry: box(0, 1),
    matrix: new Float32Array([60, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 90, 0, 0, -0.3, -30, 1]),
    material: { tag: 'unlit', color: [0.004, 0.003, 0.002], metallic: 0, roughness: 1 },
    castShadow: false,
  });
  return {
    parts: visible.concat(lightFlags),
    moving: visible.filter((part) => /^(suzu-|mote|treeLine-|ravine-|teaHedge-)/.test(part.label)),
  };
}
