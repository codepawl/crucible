import { createEnvironmentMap } from './environment.js';
function teaProbe() {
  const width = 512,
    height = 256,
    data = new Float32Array(width * height * 3);
  const sq = (x) => x * x;
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const a = 2 * Math.PI * ((i + 0.5) / width - 0.5),
        b = Math.PI * ((j + 0.5) / height);
      const x = Math.sin(a) * Math.sin(b),
        y = Math.cos(b),
        z = -Math.cos(a) * Math.sin(b);
      let light = 0.027 + 0.048 * Math.max(0, y);
      if (y > 0 && z < -0.18 && y < 0.78) light += 0.34 + 0.23 * Math.sin(39 * x + 52 * y);
      if (x < -0.34 && y > 0.18 && y < 0.85 && z < 0.4 && z > -0.83) light += 7.2 * (Math.abs(Math.sin(16 * z)) > 0.17 ? 1 : 0.14);
      if (y > 0.18 && y < 0.51 && z < -0.68 && x < 0.29) light += 3.6;
      if (y > 0.18 && y < 0.39 && x < -0.19 && z < -0.5) light += 11;
      if (y > 0.41 && y < 0.76 && z > 0.27 && x < -0.26 && Math.abs(Math.sin(z * 23)) > 0.42) light += 2.95;
      if (z < -0.58 && x < -0.04 && y > 0.27 && y < 0.3) light += 17;
      if (y > 0.32 && y < 0.36 && z < -0.59) light += 28;
      if (y > 0.21 && y < 0.72 && x < -0.79 && Math.abs(z + 0.19) < 0.049) light += 13;
      if (y > -0.13 && y < 0.53 && z > 0.54 && x < -0.36 && x > -0.48) light += 0.97;
      // Soft front reflection from the paper screen, with a narrow mullion.
      if (z > 0.31 && y > 0.12 && y < 0.78 && x < -0.04 && x > -0.58)
        light += (Math.abs(x + 0.31) < 0.025 ? 0.05 : 1.44) * (0.5 + y);
      if (y > 0.53 && y < 0.63 && x > 0.26 && x < 0.56 && z > 0.53) light += 3.1;
      light += 23 * Math.exp(-29 * (sq(x + 0.53) + sq(y - 0.49) + sq(z + 0.69)));
      const k = (j * width + i) * 3;
      data[k] = light * 0.91 + (y < 0 ? 0.066 : 0);
      data[k + 1] = light * 0.98 + (y < 0 ? 0.036 : 0);
      data[k + 2] = light * 1.13 + (y < 0 ? 0.017 : 0);
    }
  return createEnvironmentMap({ width, height, data, intensity: 0.52, showBackground: false });
}

function dress(part) {
  const material = (part.material = { ...part.material }),
    label = part.label.split('-')[0];
  if (label === 'walnut') {
    material.color = [0.71, 0.682, 0.554];
    material.roughness = 0.94;
    material.normalScale = [0.22, 0.22];
  }
  if (material.name === 'glaze') {
    material.roughness = { lacquer: 0.28, mochi: 0.226, syrup: 0.076, dish: 0.21, sencha: 0.065, kyusu: 0.197, yunomi: 0.208 }[label] ?? 0.175;
    material.metallic = 0;
    if (label === 'kyusu' || label === 'yunomi') material.ior = 1.395;
  }
  if (label === 'dish') {
    material.color = [0.88, 0.91, 0.85];
    material.clearcoat = 0.69;
    material.clearcoatRoughness = 0.12;
  }
  if ((label === 'mochi' || label === 'syrup') && material.name === 'glaze') {
    material.clearcoat = 0.39;
    material.clearcoatRoughness = 0.063;
    material.ior = 1.42;
  }
  if (label === 'mochi' && material.name === 'dark') {
    material.roughness = 0.62;
    material.color = [1.68, 1.67, 1.61];
  }
  if (material.name === 'leaf') {
    material.roughness = 0.41;
    material.color = [0.68, 0.71, 0.73];
  }
  if (material.name === 'leaf' || label === 'screen' || label === 'branches' || label === 'basin' || material.name === 'mossStone') part.castShadow = false;
  if (material.name === 'mossStone') material.color = [0.57, 0.73, 0.78];
  if (label === 'basin' && material.name === 'rock') material.color = [1.98, 2.21, 2.06];
}

export function prepare(parts) {
  parts.forEach(dress);
  return { parts, map: teaProbe(), moving: parts.filter((part) => /^(plum|camellia)-/.test(part.label)) };
}
