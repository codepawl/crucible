import { surface } from '../../src/geometry.js';
import { solveWaterfallSection } from '../../src/waterfall-flow.js';
import { solveWaterfallTerrain } from '../../src/waterfall-terrain.js';
import { stages } from './pond-jet.mjs';
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const mix = (a, b, t) => a + (b - a) * t;
const { cos, sin, abs } = Math;
const columns = 112,
  rows = 56;
const profiles = [
  [-0.333, -0.093, -10.997, -0.247, 0.099, 0.062],
  [-0.24, 0.005, -10.781, -0.147, 0.089, 0.092],
  [-0.195, 0.087, -10.557, -0.092, 0.097, 0.179],
];

// Rock dimensions and bedding, independent of the amount of water.
const geology = [
  [-0.201, 0.077, -10.899, 0.471, 0.34, 105, 0.00475],
  [-0.111, 0.078, -10.677, 0.429, 0.19, 124, 0.0062],
  [-0.056, 0.094, -10.458, 0.344, 0.055, 254, 0.0075],
];
const rowAt = (u, v) => Math.round(v * rows) * (columns + 1) + Math.round(u * columns);
function sculpt(index) {
  const [left, right, back, center, half, drop] = profiles[index];
  const [axis, radius, nose, elevation, slant, frequency, relief] = geology[index];
  const width = right - left;
  const points = [];
  for (let row = 0; row <= rows; row++) {
    const v = row / rows,
      crest = smooth((v - 0.54) / 0.46);
    for (let i = 0; i <= columns; i++) {
      const x = left + (width * i) / columns;
      const distance = x - axis;
      const front =
        nose -
        slant * distance +
        (0.0016 * sin(67 * distance + index) + 0.00083 * cos(139 * distance)) * (index === 2 ? 0.17 : 1);
      const z = mix(back, front, v);
      const channel = mix(center, axis, v) + 0.009 * sin(3 * v + index);
      const edge = abs(x - channel) - half + 0.004 * sin(121 * x + 53 * z);
      const texture =
        0.0024 * sin(132 * x + 36 * z) + 0.0016 * cos(218 * x - 105 * z) + 0.00083 * sin(573 * x + 245 * z);
      const basin = texture + 0.019 * smooth((edge + 0.017) / 0.036) - 0.004 * sin(Math.PI * v) ** 2;
      const ridge =
        relief *
        (0.79 * sin(frequency * distance + index) +
          0.39 * cos(frequency * distance * 1.7 + 0.6) +
          0.23 * sin(74 * distance));
      const bank = 0.024 * smooth((abs(distance) - radius + 0.009) / 0.031);
      const bed = elevation + 0.004 * (1 - v) + mix(basin, ridge + bank, crest);
      points.push({
        x,
        z,
        bed,
      });
    }
  }
  const wallRows = 16;
  const rock = surface(columns, rows + wallRows, (u, v) => {
    const row = Math.round(v * (rows + wallRows));
    const { x, z, bed } = points[rowAt(u, Math.min(row / rows, 1))];
    if (row <= rows)
      return {
        position: [x, bed, z],
        normal: [0, 1, 0],
      };
    const fraction = (row - rows) / wallRows;
    const ledge =
      0.007 * sin(78 * x + 5 * fraction) + 0.004 * cos(248 * x + 16 * fraction) + 0.003 * sin(407 * x + 41 * fraction);
    const depth = drop * fraction;
    const setback =
      0.0015 * smooth(fraction * 16) +
      0.014 * smooth(fraction * 3) +
      0.016 * fraction +
      smooth((fraction - 0.08) * 5) * ledge;
    return {
      position: [x, bed - depth, z - setback],
      normal: [0.23 * sin(x * 118 + fraction * 8), 0.42 - fraction * 0.7, 1],
    };
  });
  // Close both ends and the upstream face, following the irregular front.
  const stride = columns + 1;
  const rim = [];
  for (let i = 0; i <= columns; i++) rim.push(i);
  for (let j = 1; j <= rows; j++) rim.push(j * stride + columns);
  for (let i = columns - 1; i >= 0; i--) rim.push(rows * stride + i);
  for (let j = rows - 1; j > 0; j--) rim.push(j * stride);
  const coords = Array.from(rock.positions),
    normals = Array.from(rock.normals),
    indices = Array.from(rock.indices);
  let previous = rim;
  for (let j = 1; j <= wallRows; j++) {
    const layer = rim.map((i) => {
      if (i >= rows * stride) return i + j * stride;
      const fraction = j / wallRows,
        { x, z, bed } = points[i];
      const side = i % stride === 0 ? -1 : i % stride === columns ? 1 : 0;
      const fracture = 0.005 * sin(227 * z + fraction * 4) + 0.005 * cos(128 * x + z * 159 + fraction * 7);
      const shift = 0.013 * sin(fraction * Math.PI) - 0.008 * fraction + fracture * smooth(fraction * 6);
      const id = coords.length / 3;
      coords.push(x + side * shift, bed - fraction * drop, z - (i <= columns ? shift : 0));
      normals.push(side, 0.15, i <= columns ? -1 : 0);
      return id;
    });
    for (let k = 0; k < rim.length; k++) {
      const next = (k + 1) % rim.length;
      if (rim[k] >= rows * stride && rim[next] >= rows * stride) continue;
      indices.push(previous[k], layer[k], previous[next], previous[next], layer[k], layer[next]);
    }
    previous = layer;
  }
  const bottom = coords.length / 3;
  coords.push(center, elevation - drop - 0.016, back + 0.05);
  normals.push(0, -1, 0);
  for (let k = 0; k < rim.length; k++) indices.push(previous[k], bottom, previous[(k + 1) % rim.length]);
  rock.positions = new Float32Array(coords);
  rock.normals = new Float32Array(normals);
  rock.indices = new Uint32Array(indices);
  rock.uvs = new Float32Array((coords.length / 3) * 2);
  const part = {
    label: 'fallstone-shelf-' + index,
    geometry: rock,
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: {
      color: [0.051, 0.045, 0.036],
    },
  };
  const survey = {
    columns,
    rows: rows + 2,
    positions: rock.positions.subarray(0, 3 * stride * (rows + 3)),
  };
  return {
    points,
    part,
    survey,
    width,
  };
}
function cover({ points, width }, flowRate, section) {
  for (let row = 0; row <= rows; row++) {
    const slice = points.slice(row * (columns + 1), (row + 1) * (columns + 1));
    const speed = section.speed * mix(0.72, 1, smooth((row / rows - 0.52) / 0.48));
    const { level } = solveWaterfallSection({
      bed: slice.map((part) => part.bed),
      width,
      speed,
      flowRate,
    });
    for (const point of slice) {
      point.level = level;
      point.depth = level - point.bed;
    }
  }
  const curveRows = 5;
  const top = surface(columns, rows + curveRows, (u, v) => {
    const row = Math.round(v * (rows + curveRows));
    const edge = Math.max(0, row - rows) / curveRows;
    const { x, z, level, depth } = points[rowAt(u, Math.min(row / rows, 1))];
    const radius = Math.max(0, depth);
    const angle = edge * Math.PI * 0.5;
    return {
      position: [x, level - radius * (1 - cos(angle)), z + 0.48 * radius * sin(angle)],
      normal: [0, cos(angle), sin(angle)],
    };
  });
  for (let i = 0; i < top.uvs.length / 2; i++) {
    top.uvs[2 * i] = points[Math.min(i, rows * (columns + 1) + (i % (columns + 1)))].depth;
    top.uvs[2 * i + 1] = Math.min(1, Math.floor(i / (columns + 1)) / rows);
  }
  return top;
}
export function terrainCascade(flowRate) {
  const rock = profiles.map((_, index) => sculpt(index));
  const shelves = rock.map((shelf) => shelf.survey);
  const result = solveWaterfallTerrain({
    shelves,
    flowRate,
    supplyHead: 0.812,
    loss: 0.45,
    retention: 0.68,
    poolLevel: stages.at(-1).base,
  });
  return {
    ...result,
    shelves: rock.map((shelf) => shelf.part),
    surfaces: rock.map((shelf, i) => cover(shelf, flowRate, result.sections[i])),
  };
}
