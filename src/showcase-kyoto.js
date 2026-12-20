// The path shares each leaf and bark mesh across the forest. Keep the local
// tint and shadow flag on the instance so that trunks still batch together.
function shadeLeaves(part, material) {
  const { label, matrix } = part;
  const depth = -matrix[14];
  const height = matrix[13];
  const far = /^(fir|bluefir|forest)-/.test(label);
  const variation = 0.82 + 0.26 * Math.cos(depth * 15);
  const zone = Math.exp(-((matrix[12] / 5.6) ** 2));
  const light = far ? (depth > 38 ? 1.12 + zone * 1.28 : 1.2) : height > 5 ? 1.26 : 1.39;
  const gain = far ? 0.81 : height > 4 ? (depth < 16 ? 1.79 : 1.25) : height < 1.65 ? (variation > 0.91 ? 0.79 : 0.32) : 0.94;
  const intensity = far ? 1.48 : /^(maple|sunleaf)-/.test(label) ? 0.73 : 0.74;
  material.tag = 'unlit';
  material.color = [0.95, 0.88, 1.06].map(channel => intensity * channel * variation * light * gain);
  if (far && depth > 37) {
    material.emissiveColor = [0.049, 0.078, 0.061].map(channel => channel * (0.24 + zone) * Math.min(0.84, Math.max(0.04, (height - 4) * 0.063)));
    material.emission = 1;
  }
  if (/^(bracken|shield|sedge)-/.test(label)) {
    const sun = Math.sin(1.31 * depth + matrix[12] * 4.11) + 0.45 * Math.cos(depth * 7.56);
    const shade = (matrix[12] > 0 ? 0.28 : 0.19) + Math.max(0, sun) ** 3 * (matrix[12] > 0 ? 1.01 : 0.29);
    material.color = [shade * 0.91, shade * 0.89, shade * 1.23];
  }
  if (depth > 30 || /^(forest|sedge|bracken|shield|bluefir)-/.test(label)) part.castShadow = false;
  if (label.startsWith('bamboo')) material.color = [0.74, 0.78, 0.64];
  if (part.name.startsWith('spruce')) material.color = [1.58, 1.69, 1.68].map(channel => channel * variation);
}

export function dressKyoto(parts) {
  // Restore the baked light after import. The file stores 1/64 of
  // the linear RGB value so highlights fit glTF's [0, 1] colour range.
  const restored = new Set();
  for (const part of parts) {
    const colors = part.geometry.colors;
    if (colors && !restored.has(colors)) {
      restored.add(colors);
      for (let i = 0; i < colors.length; i++) colors[i] *= 64;
    }
    const { matrix, label } = part;
    const material = { ...part.material };
    part.material = material;
    switch (material.name) {
      case 'leaf':
        shadeLeaves(part, material);
        break;
      case 'oak':
        if (part.name === 'torii') Object.assign(material, { color: [2, 0.89, 0.71], emissiveColor: [0.009, 0.002, 0.001], emission: 1 });
        else material.color = [1.14, 0.84, 0.59];
        break;
      case 'lamp':
        Object.assign(material, { tag: 'unlit', color: [1.24, 0.74, 0.65], emissiveColor: [0, 0, 0], emission: 0 });
        break;
      case 'bark': {
        const light = matrix[14] < -39 ? 0.26 : matrix[14] < -22 ? 0.67 : matrix[12] > 0 ? 1.44 : matrix[14] < -10 ? 1.66 : 0.78;
        material.color = [4.6 * light, 5 * light, 5.11 * light];
        break;
      }
      case 'soil':
        if (label.startsWith('mossBank-')) Object.assign(material, { color: [3.24, 3.35, 2.27], normalScale: [0.87, 0.87] });
        break;
      case 'mossStone':
        material.color = matrix[12] < 0 ? [2.05, 1.87, 1.73] : [1.53, 1.48, 1.33];
        break;
      case 'gravel':
        Object.assign(material, { color: [1.42, 1.14, 1.015], normalScale: [0.91, 0.91] });
        break;
      case 'iron':
        Object.assign(material, { metallic: 0.36, roughness: 0.6, color: [0.68, 0.65, 0.57] });
        break;
      case 'silk':
        if (label.startsWith('guardian-')) material.color = [2.75, 2.96, 3.19];
        break;
      case 'paving':
        if (label.startsWith('turnoff-')) material.color = [0.68, 0.64, 0.56];
        break;
    }
  }
}
