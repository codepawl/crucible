import { createNoiseHeight } from '../../src/terrain.js';
import { seededRandom } from '../../src/seeded-random.js';
import { icoSphere } from '../../src/geometry.js';
import { buildLaunch } from './summit-launch.js';
import { buildTerrainNormalMap, buildValleySkyOcclusion } from './summit-occlusion.js';
const { sin, cos, abs, min, max } = Math;
export function buildSummit(gl) {
  let seed = 0;
  const random = () => seededRandom(seed++, 1, 138);
  let data = [];
  function uploadMesh(label) {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
    }
    const count = data.length / 6;
    if (label) meshStats[label] = Math.round(count / 3);
    data = [];
    return () => {
      gl.bindVertexArray(array);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    };
  }
  const meshStats = {};
  function tri(a, b, third, color) {
    data.push(...a, ...color, ...b, ...color, ...third, ...color);
  }
  function quad(a, b, third, depth, color) {
    tri(a, b, third, color);
    tri(a, third, depth, color);
  }
  const stone = icoSphere(2);
  function appendShape(shape, x, y, z, w, h, depth, color, rotation = 0, rough = 0) {
    const vertices = [];
    for (let i = 0; i < shape.positions.length; i += 3) {
      const scale = 1 + rough * (random() - 0.5);
      const u = w * scale * shape.positions[i],
        v = h * scale * shape.positions[i + 1];
      vertices.push([
        x + u * cos(rotation) - v * sin(rotation),
        y + v * cos(rotation) + u * sin(rotation),
        z + depth * scale * shape.positions[i + 2],
      ]);
    }
    for (const index of shape.indices) data.push(...vertices[index], ...color);
  }
  // Keep the same lake bed for the shoreline mesh and the underwater depth lookup.
  const relief = createNoiseHeight(
    {
      featureSize: 35,
      warp: 8,
      warpFeatureSize: 30,
      octaves: 7,
      amplitude: 10,
      mountainAmplitude: 50,
      mountainMask: () => 1,
    },
    41,
  );
  const fine = createNoiseHeight(
    { featureSize: 7, warp: 2, warpFeatureSize: 6, octaves: 5, amplitude: 2, mountainMask: () => 0 },
    7,
  );
  function height(x, z) {
    const edge = min(abs(x) - 29 - 10 * sin(z * 0.092) - 5 * cos(z * 0.173) - 5 * sin(z * 0.18 + x * 0.09), z + 137);
    const coast = fine(x, z) + edge * 0.31;
    const line = abs(x + 5 * sin(z * 0.14));
    const slope = max(line * 0.98 - 48, -z * 0.86 - 124);
    const rise = max(0, min(1, slope / 52));
    const base = min(coast, 5 + fine(x * 0.46, z * 0.46) * 2.1);
    const distance = max(0, max(line - 69, -z - 171));
    const massif =
      rise *
      (15 +
        relief(x, z) * 0.84 +
        15 * sin(0.061 * x + z * 0.036) +
        10 * cos(z * 0.068) +
        4.2 * fine(x * 0.89, z * 0.39) +
        1.74 * fine(x * 1.6, z * 1.1));
    const bottom = -3.73 + fine(x * 0.57, z * 0.57) * 1.54 + 1.38 * cos(z * 0.191 + x * 0.132);
    return max(base, bottom) + massif + min(distance * 0.15, 8);
  }
  const depthSamples = new Uint8Array(521 * 396);
  const heightGrid = new Float32Array(521 * 396);
  let previousRow;
  for (let j = -320; j <= 75; j++) {
    const row = [];
    for (let i = -260; i <= 260; i++) {
      const x = i * 0.76,
        z = j * 0.76;
      const point = [x, height(x, z), z];
      const cellIndex = (j + 320) * 521 + i + 260;
      heightGrid[cellIndex] = point[1];
      depthSamples[cellIndex] = min(255, max(0, Math.round(-point[1] * 28)));
      if (previousRow && row.length && Math.max(point[1], previousRow[row.length][1], row.at(-1)[1]) > -1.8)
        quad(previousRow[row.length - 1], previousRow[row.length], point, row.at(-1), [-1, 0, 0]);
      row.push(point);
    }
    previousRow = row;
  }
  const skyOcclusion = buildValleySkyOcclusion(heightGrid);
  const terrainNormalMap = buildTerrainNormalMap(heightGrid);
  const land = uploadMesh('landTris');
  for (let i = 0; i < 2150; i++) {
    const z = 45 - random() * 169,
      x = (random() - 0.5) * 98,
      y = height(x, z);
    if (abs(y) > 1.35) continue;
    const r = 0.12 + random() ** 4 * 1.56;
    appendShape(stone, x, y - 0.16, z, r, r * 0.77, r * 0.84, [-2, 0, 0], random(), 0.17);
  }
  const rocks = uploadMesh('rockTris');
  const shoreSeed = seed;
  for (let index = 0; index < 280; index++) {
    const sign = random() < 0.5 ? -1 : 1,
      z = random() * 106 - 93;
    let x = 2;
    while (x < 50 && height(sign * x, z) < -0.22) x += 0.63;
    x += random() * 2;
    const y = height(sign * x, z);
    if (y > 2.5) continue;
    const scale = 0.26 + random() ** 3 * 1.64;
    appendShape(stone, sign * x, y - 0.16, z, scale, scale * 0.71, scale * 0.83, [-2, 0, 0], random() * 0.63, 0.28);
  }
  const shoreline = uploadMesh('shorelineTris');
  seed = shoreSeed;
  function groveField(x, z) {
    return 0.5 + 0.5 * sin(x * 0.067 + cos(z * 0.053) * 1.9) * cos(z * 0.071 - sin(x * 0.049) * 1.4);
  }
  function fir(x, y, z, baseHeight) {
    const grove = groveField(x, z);
    const altitudeFactor = 1 - 0.34 * max(0, min(1, (y - 9) / 14));
    const h = baseHeight * altitudeFactor * (0.78 + 0.44 * groveField(x * 0.8 + 13, z * 0.8 - 7));
    const species = grove + (random() - 0.5) * 0.35;
    const isPine = species >= 0.52;
    const tint = (0.42 + random() * 0.89) * (0.86 + 0.28 * grove);
    const groveWarm = 0.84 + 0.34 * groveField(x * 0.65 - 19, z * 0.65 + 23);
    const w = h * (isPine ? 0.142 + 0.092 * random() : 0.096 + 0.066 * random());
    const leanX = (random() - 0.5) * 0.05 * h;
    const leanZ = (random() - 0.5) * 0.05 * h;
    const bark = isPine ? [0.21, 0.135, 0.088] : [0.165, 0.116, 0.08];
    quad(
      [x - w * 0.05, y, z],
      [x + w * 0.05, y, z],
      [x + leanX + 0.02, y + h, z + leanZ],
      [x + leanX - 0.02, y + h, z + leanZ],
      bark,
    );
    const count = abs(x) < 39 && z > -93 ? 113 : 54;
    const gapPhase = random() * 6.283;
    const voidThreshold = isPine ? 0.26 + 0.12 * random() : 0.18 + 0.11 * random();
    const crownBase = isPine ? 0.24 : 0.14;
    for (let k = 0; k < count; k++) {
      const t = k / count,
        a = k * 2.4 + (random() - 0.5) * 0.22;
      const canopyDensity = 0.5 + 0.5 * sin(a * 2 + gapPhase + t * 4.5) * cos(t * 7 + gapPhase * 0.7);
      if (t > 0.18 && t < 0.9 && canopyDensity < voidThreshold) continue;
      const r = w * (1 - t) ** (isPine ? 0.64 : 0.78) * (0.52 + 0.58 * random());
      const cx = x + leanX * t;
      const cz = z + leanZ * t;
      const b = y + h * (crownBase + (1 - crownBase) * t);
      const brightness = (0.43 + random() * 0.55) * tint * (0.58 + 0.62 * t);
      const color = isPine
        ? [0.132 * brightness * groveWarm, 0.214 * brightness, 0.09 * brightness / groveWarm]
        : [0.092 * brightness * groveWarm, 0.194 * brightness, 0.122 * brightness / Math.sqrt(groveWarm)];
      const droop = isPine ? 0.14 + 0.12 * (1 - t) : 0.23 + 0.14 * (1 - t);
      const tip = [cx + r * cos(a), b - r * droop, cz + r * sin(a)];
      const top = [cx, min(b + h * 0.103, y + h * 1.02), cz];
      for (const side of [-1, 1]) {
        const end = [cx + r * 0.76 * cos(a + side * 0.39), b - r * 0.12, cz + r * 0.76 * sin(a + side * 0.39)];
        tri(top, tip, end, color);
        if (count > 50) {
          for (let twigIndex = 0; twigIndex < 4; twigIndex++) {
            const fraction = random();
            const point = tip.map((v, i) => v * fraction + end[i] * (1 - fraction));
            const reach = 0.08 + 0.23 * fraction;
            const twig = [
              point[0] + r * reach * cos(a + side * 0.54),
              point[1] - random() * r * 0.33,
              point[2] + r * reach * sin(a + side * 0.54),
            ];
            const base = point.map((v, i) => v * 0.77 + top[i] * 0.23);
            tri(base, point, twig, color);
          }
        }
      }
    }
  }
  for (let i = 0; i < 8100; i++) {
    const x = (random() - 0.5) * 170,
      z = 45 - random() * 201,
      y = height(x, z);
    if (y > 0.22 && y < 15) fir(x, y - 0.48, z, 2.55 + random() ** 1.36 * 7.59);
  }
  const closeForest = uploadMesh('closeForestTris');
  for (let index = 0; index < 9200; index++) {
    const x = (random() - 0.5) * 157,
      z = -random() * 175;
    const y = height(x, z);
    if (y > 0.52 && y < 24 && Math.hypot(x, z + 22) > 47) fir(x, y - 0.42, z, 2.17 + random() ** 1.1 * 5.57);
  }
  const farForest = uploadMesh('farForestTris');
  function forest() {
    closeForest();
    farForest();
    alder();
  }
  function pipe(start, end, radius, color, endRadius = radius, segments = 14) {
    let axis = end.map((v, i) => v - start[i]);
    const norm = Math.hypot(...axis);
    axis = axis.map((v) => v / norm);
    const across = abs(axis[1]) > 0.97 ? [1, 0, 0] : [axis[2], 0, -axis[0]];
    const right = across.map((v) => v / Math.hypot(...across));
    const up = axis.map((_, i) => axis[(i + 1) % 3] * right[(i + 2) % 3] - axis[(i + 2) % 3] * right[(i + 1) % 3]);
    const point = (a, origin, r) => origin.map((v, i) => v + r * (cos(a) * right[i] + sin(a) * up[i]));
    for (let i = 0; i < segments; i++) {
      const a = (6.283185 * i) / segments,
        b = (6.283185 * (i + 1)) / segments;
      quad(point(a, start, radius), point(b, start, radius), point(b, end, endRadius), point(a, end, endRadius), color);
    }
  }
  const { boat, body, head, windshield } = buildLaunch({ uploadMesh, appendShape, pipe, quad, random });
  // The red channel doubles as a material marker. Negative values select terrain (-1) or shore rocks (-2).
  {
    for (let i = 0; i < 1450; i++) {
      const z = 17 - random() * 151,
        x = (i % 2 ? 1 : -1) * (13 + random() * 31);
      const y = height(x, z);
      if (y < 0.11 || y > 3.6) continue;
      const h = 1.12 + random() ** 2 * 6.7;
      const bark = [0.18, 0.139, 0.096];
      const trunk = [x + 0.09 * h * (random() - 0.5), y + h * 0.57, z];
      pipe([x, y - 0.89, z], trunk, 0.019 * h, bark, 0.01 * h, 6);
      const tint = 0.34 + random() * 0.47;
      for (let j = 0; j < 11; j++) {
        const a = j * 2.4,
          r = 0.26 * h * (1 - j * 0.056) * random() ** 0.41;
        const center = [trunk[0] + cos(a) * r, y + h * (0.36 + j * 0.055 + 0.07 * random()), z + sin(a) * r];
        pipe([x, y + 0.23 * h, z], center, 0.009 * h, bark, 0.002 * h, 5);
        for (let k = 0; k < 88; k++) {
          const v = random() * 2 - 1,
            u = random() * 6.283,
            b = 0.156 * h * random() ** 0.26,
            w = b * Math.sqrt(1 - v * v);
          const [leafX, leafY, leafZ] = [center[0] + w * cos(u), center[1] + v * b, center[2] + w * sin(u)];
          const size = h * (0.024 + 0.036 * random()),
            g = (0.117 + 0.114 * random()) * (1 + 0.15 * v);
          const pitch = random();
          const color = [g * tint, g, 0.35 * g];
          if (Math.abs(x) < 36 && z > -78) {
            // Fold each close leaf along the midrib. The two halves catch different light.
            const angle = u + pitch * 3;
            const tip = [leafX + size * cos(angle), leafY + size * (pitch - 0.68), leafZ + size * sin(angle)];
            const heel = [leafX - size * cos(angle), leafY - size * (pitch - 0.68), leafZ - size * sin(angle)];
            const ridge = [leafX, leafY + size * 0.211, leafZ];
            for (const side of [-1, 1]) {
              const width = side * size * 0.51;
              const edge = [leafX + width * sin(angle), leafY + width * v, leafZ - width * cos(angle)];
              tri(heel, ridge, edge, color);
              tri(ridge, tip, edge, color);
            }
          } else {
            tri(
              [leafX - size, leafY, leafZ],
              [leafX + size, leafY + size * pitch, leafZ + size * sin(u)],
              [leafX, leafY + size * v * 1.7, leafZ + size],
              color,
            );
          }
        }
      }
    }
  }
  // An overhanging branch in the opening shot, with curved blades and a raised midrib.
  function leafBlade(base, angle, length, tilt, green, curl = 0) {
    const point = (fraction, side) => {
      const span = length * fraction;
      const bow = sin(Math.PI * fraction);
      const asymmetry = side > 0 ? 1.06 : side < 0 ? 0.92 : 1;
      const spread = length * 0.28 * bow * side * asymmetry * (0.95 + 0.055 * cos(fraction * 31.416));
      const localAngle = angle + curl * fraction * fraction;
      return [
        base[0] + cos(localAngle) * span - sin(localAngle) * spread,
        base[1] +
          length * (tilt * fraction - 0.42 * fraction * fraction + 0.12 * bow - 0.09 * abs(side) * bow) +
          spread * 0.34,
        base[2] + sin(localAngle) * span + cos(localAngle) * spread,
      ];
    };
    for (let section = 0; section < 10; section++) {
      const start = section / 10,
        end = (section + 1) / 10;
      const middle = point(start, 0),
        next = point(end, 0);
      for (const side of [-1, 1]) {
        const light = green * (1 + 0.11 * side + 0.24 * start);
        quad(middle, point(start, side), point(end, side), next, [light * (0.64 + 0.12 * start), light, 0.17 * light]);
      }
      pipe(middle, next, length * 0.005, [0.31, 0.346, 0.079], length * 0.003, 4);
    }
  }
  const branchPoint = (fractionAlong) => [
    11.53 - 4.17 * fractionAlong,
    0.09 + 4.58 * fractionAlong - 2.52 * fractionAlong * fractionAlong,
    -14.5 - 0.72 * fractionAlong,
  ];
  for (let stem = 0; stem < 6; stem++) {
    const base = branchPoint(0.37 + 0.025 * stem);
    const tip = [base[0] - 0.42 + stem * 0.14, base[1] + 0.82 + 0.33 * random(), base[2] + 0.44 * stem - 0.92];
    pipe(base, tip, 0.015, [0.136, 0.102, 0.074], 0.004, 7);
    for (let twig = 2; twig < 16; twig++) {
      const fraction = twig / 16;
      const joint = base.map((value, index) => value * (1 - fraction) + tip[index] * fraction);
      leafBlade(joint, twig * 2.4, 0.13 + 0.14 * random(), random() * 0.85, 0.214 + 0.115 * random(), (random() - 0.5) * 0.16);
    }
  }
  for (let index = 0; index < 19; index++) {
    const fractionAlong = index / 19,
      base = branchPoint(fractionAlong);
    pipe(
      base,
      branchPoint(fractionAlong + 1 / 19),
      0.068 * (1 - fractionAlong),
      [0.137, 0.104, 0.069],
      0.068 * (1 - fractionAlong - 1 / 19) + 0.003,
      9,
    );
    if (index < 5) continue;
    for (const side of [-1, 1]) {
      const angle = side * (0.98 + 0.87 * random()) + 1.73;
      const reach = 0.38 + 0.58 * random();
      const tilt = random() * 0.92 - 0.17;
      const twig = (t) => [
        base[0] + t * reach * cos(angle),
        base[1] + reach * (t * tilt - 0.24 * t * t),
        base[2] + t * reach * sin(angle),
      ];
      for (let leaf = 0; leaf < 10; leaf++) {
        pipe(
          twig(leaf * 0.1),
          twig(leaf * 0.1 + 0.1),
          0.008 - 0.00062 * leaf,
          [0.174, 0.146, 0.052],
          0.0075 - 0.00062 * leaf,
          5,
        );
        if (leaf > 1)
          leafBlade(
            twig(leaf * 0.1),
            angle + (leaf % 2 ? 1 : -1) * (0.57 + random()),
            0.114 + 0.134 * random(),
            0.8 * random(),
            0.211 + 0.115 * random(),
          );
      }
    }
  }
  const alder = uploadMesh('alderTris');
  meshStats.forestTris = (meshStats.closeForestTris ?? 0) + (meshStats.farForestTris ?? 0) + (meshStats.alderTris ?? 0);
  meshStats.totalTris = Object.values(meshStats).reduce((sum, count) => sum + count, 0) - meshStats.forestTris;

  return { land, rocks, shoreline, forest, depthSamples, skyOcclusion, terrainNormalMap, meshStats, boat, body, head, windshield };
}
