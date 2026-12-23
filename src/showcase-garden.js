const { sin } = Math;
function seed(n) {
  return () => (n = (Math.imul(1664525, n) + 1013904223) >>> 0) / 4294967296;
}
// A moving, shallow cloud deck well beyond the houses. Fractal density gives
// the darker ceiling and a silver break toward the far end of the garden.
function cloudDeck() {
  const r = seed(788),
    table = Float32Array.from({ length: 65536 }, r);
  const sampleNoise = (x, y) => table[(x & 255) + 256 * (y & 255)];
  function noise(x, y) {
    const u = Math.floor(x),
      v = Math.floor(y),
      a = x - u,
      b = y - v,
      blend = a * a * (3 - 2 * a),
      t = b * b * (3 - 2 * b);
    return ((1 - blend) * sampleNoise(u, v) + blend * sampleNoise(u + 1, v)) * (1 - t) + ((1 - blend) * sampleNoise(u, v + 1) + blend * sampleNoise(u + 1, v + 1)) * t;
  }
  function density(x, y) {
    let n = 0;
    for (let k = 0, frequency = 1; k < 5; k++, frequency *= 2) n += (noise(x * frequency + 10, y * frequency) - 0.5) * Math.pow(0.46, k);
    return n;
  }
  const pos = [],
    normal = [],
    color = [],
    indices = [];
  const w = 448,
    h = 178;
  for (let j = 0; j <= h; j++)
    for (let i = 0; i <= w; i++) {
      const x = (i - 152) / 144,
        y = j / 144,
        cloudDensity = density(5.7 * x + 1.5 * y + 4.5, y * 9 + 39);
      const light = 0.254 + 0.56 * (1 - y) ** 3 + 0.177 * cloudDensity + 0.022 * sin(y * 17 + x * 5.2);
      pos.push((x - 0.5) * 69, -3 + y * 72, -84 + 0.38 * cloudDensity);
      normal.push(0, 0, 1);
      color.push(light * 0.82, light * 0.927, light * 1.14);
      if (i < w && j < h) {
        const corner = j * (w + 1) + i;
        indices.push(corner, corner + 1, corner + w + 1, corner + w + 1, corner + 1, corner + w + 2);
      }
    }
  return {
    name: 'clouds',
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    geometry: {
      positions: new Float32Array(pos),
      normals: new Float32Array(normal),
      colors: new Float32Array(color),
      indices: new Uint32Array(indices),
    },
    material: { color: [1, 1, 1], tag: 'unlit', roughness: 1, metallic: 0, doubleSided: true },
    castShadow: false,
  };
}
function plantGarden(parts) {
  for (const part of parts) {
    const material = (part.material = { ...part.material });
    const tint = (r, g, b) => (material.color = material.color.map((v, k) => v * [r, g, b][k]));
    if (material.name === 'leaf') {
      material.roughness = 1;
      if (['bough', 'bank', 'needles', 'niwaki'].includes(part.label)) {
        material.tag = 'unlit';
        if (part.label === 'bank') tint(0.48, 0.52, 0.42);
        else if (part.label === 'bough') tint(0.41, 0.39, 0.26);
        else if (part.label === 'niwaki') tint(0.67, 0.63, 0.53);
        else tint(0.65, 0.7, 0.8);
      } else if (part.label?.startsWith('cedar') || part.label?.startsWith('low-pine')) {
        tint(1.29, 1.31, 0.87);
        material.emission = 0.0017;
        material.emissiveColor = [0.59, 1, 0.33];
      } else tint(0.48, 0.52, 0.36);
    }
    if (material.name === 'rock' && part.label === 'bough') tint(1.66, 1.84, 1.6);
    if (part.label === 'mountain') {
      material.tag = 'unlit';
      material.color = [0.45, 0.49, 0.51];
      part.castShadow = false;
    }
    if (material.name === 'iron' && part.label === 'pavilion') {
      material.roughness = 0.79;
      material.metallic = 0.06;
      tint(0.91, 0.67, 0.52);
    }
    if (material.name === 'bark') {
      tint(2.1, 2.26, 2.13);
      material.roughness = 0.86;
    }
    if (material.name === 'tile') {
      tint(2.15, 2.11, 2.05);
      material.roughness = 0.5;
      material.metallic = 0.18;
    }
    if (material.name === 'wood' || material.name === 'oak') tint(1.79, 1.87, 1.78);
  }
  parts.push(cloudDeck());
}

export function prepare(parts) {
  plantGarden(parts);
  const clouds = parts.at(-1);
  return {
    parts,
    advance(time) {
      clouds.matrix[12] = time * 0.133;
    },
  };
}
