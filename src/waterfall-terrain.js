import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';
import { solveWaterfallSection } from './waterfall-flow.js';
import { sampleWaterJet } from './physics-water-jet.js';

// Follow each surveyed strip downstream. A folded face or a sustained
// drop below free flight marks a loss of support, unlike a small bump.
function traceStrip(positions, stride, column, rows, speed, downwardSpeed) {
  let offset = 3 * column;
  for (let row = 0; row < rows; row++, offset += stride) {
    const next = offset + stride;
    const run = positions[next + 2] - positions[offset + 2];
    const drop = positions[offset + 1] - positions[next + 1];
    if (run <= 0 && drop > 0) break;
    if (run <= 0) throw new RangeError('Order shelf rows downstream in increasing Z.');
    const time = run / speed;
    if (drop > 1.5 * run && drop > .001 + downwardSpeed * time + 4.905 * time * time &&
        (row + 1 === rows || positions[next + stride + 1] <= positions[next + 1])) break;
  }
  return { x: positions[offset], height: positions[offset + 1], z: positions[offset + 2] };
}

function survey(shelf, flowRate) {
  rejectUnknownKeys(shelf, ['positions', 'columns', 'rows', 'speed', 'downwardSpeed'], 'shelf');
  const { positions, columns, rows, speed, downwardSpeed = .1 } = shelf;
  boundedInteger(columns, 'columns', 1, 4096, 32);
  boundedInteger(rows, 'rows', 1, 4096, 16);
  boundedNumber(speed, 'speed', .001, 100, 1);
  boundedNumber(downwardSpeed, 'downwardSpeed', .001, 10, .1);
  const stride = 3 * (columns + 1);
  if (positions?.length !== stride * (rows + 1)) throw new RangeError('Pass one XYZ triple per shelf vertex.');
  for (const value of positions) boundedNumber(value, 'shelf coordinate', -1000, 1000, 0);
  const rim = Array.from({ length: columns + 1 }, (_, i) =>
    traceStrip(positions, stride, i, rows, speed, downwardSpeed));
  const width = rim[columns].x - rim[0].x;
  const spacing = width / columns;
  for (let i = 1; i <= columns; i++) {
    if (rim[i].x <= rim[i - 1].x || Math.abs(rim[i].x - rim[0].x - i * spacing) > .00001) {
      throw new RangeError('Space the columns evenly across X, left to right.');
    }
  }
  const bed = rim.map(point => point.height);
  const { level, depths } = solveWaterfallSection({ bed, width, speed, flowRate });
  // Interpolate the shoreline rather than snapping the edge to a grid cell.
  const spans = [];
  let span;
  for (let i = 0; i < columns; i++) {
    const left = level - bed[i];
    const right = level - bed[i + 1];
    if (left <= 0 && right <= 0) continue;
    const start = left > 0 ? 0 : -left / (right - left);
    const end = right > 0 ? 1 : left / (left - right);
    if (!span) {
      span = { start: i + start, area: 0 };
      spans.push(span);
    }
    span.end = i + end;
    span.area += spacing * (depths[i] + depths[i + 1]) * .5;
    if (right <= 0) span = null;
  }
  return { level, speed, downwardSpeed, rim, spans };
}

function sampleRim(rim, coordinate) {
  const index = Math.min(rim.length - 2, Math.floor(coordinate));
  const point = rim[index];
  const next = rim[index + 1];
  const fraction = coordinate - index;
  return [point.x + fraction * (next.x - point.x), point.z + fraction * (next.z - point.z)];
}

function launch(section, landing, span) {
  const { rim, level, speed, downwardSpeed } = section;
  const [left, near] = sampleRim(rim, span.start);
  const [right, far] = sampleRim(rim, span.end);
  const [x, z] = sampleRim(rim, (span.start + span.end) / 2);
  const width = Math.hypot(right - left, far - near);
  boundedNumber(width, 'wet span width', .002, 1, .04);
  const drop = level - landing;
  boundedNumber(drop, 'shelf drop', .005, 5, .2);
  const { time } = sampleWaterJet({ drop, horizontalSpeed: speed, downwardSpeed });
  const forward = speed * time;
  const lateral = forward * (near - far) / (right - left);
  return {
    lip: [x, level, z], hit: [x + lateral, landing, z + forward],
    edge: Array.from({ length: 25 }, (_, i) =>
      sampleRim(rim, span.start + (span.end - span.start) * i / 24)),
    width, downwardSpeed, flowWeight: span.area * speed,
  };
}

// Solve the fast branch of the specific energy equation. Include the
// kinetic head lost in the receiving basin and a local drag coefficient.
function fromHead(shelf, flowRate, head, loss) {
  if (shelf.speed !== undefined || shelf.downwardSpeed !== undefined) {
    throw new RangeError('Omit shelf speeds when supplying a head.');
  }
  const { columns, positions } = shelf;
  const trial = survey({ ...shelf, speed: 1 }, flowRate);
  const gravity = 9.81;
  const minimum = Math.min(...trial.rim.map(point => point.height));
  if (head <= minimum) throw new RangeError('Raise the supply head above the shelf.');
  let speed = Math.sqrt(2 * gravity * (head - minimum) / (1 + loss));
  let result;
  for (let iteration = 0; iteration < 32; iteration++) {
    result = survey({ ...shelf, speed }, flowRate);
    const available = head - result.level;
    if (available <= 0) throw new RangeError('Increase supply head or reduce the flow rate.');
    const next = Math.sqrt(2 * gravity * available / (1 + loss));
    if (Math.abs(next - speed) < 1e-8) break;
    speed = next;
    if (iteration === 31) throw new RangeError('The requested flow exceeds the available head.');
  }
  let slope = 0;
  let wet = 0;
  for (let i = 0; i <= columns; i++) {
    const point = result.rim[i];
    const depth = Math.max(0, result.level - point.height);
    const run = point.z - positions[3 * i + 2];
    if (run <= 0 || !depth) continue;
    slope += depth * Math.max(0, (positions[3 * i + 1] - point.height) / run);
    wet += depth;
  }
  const downwardSpeed = Math.max(.001, speed * slope / Math.max(1e-9, wet));
  return survey({ ...shelf, speed, downwardSpeed }, flowRate);
}

/** Recompute when the discharge or rock topography changes. Units are metres and seconds. */
export function solveWaterfallTerrain(options) {
  rejectUnknownKeys(options, ['shelves', 'poolLevel', 'flowRate', 'supplyHead', 'loss', 'retention'], 'terrain waterfall');
  const { shelves, poolLevel, flowRate } = options;
  boundedNumber(poolLevel, 'poolLevel', -1000, 1000, 0);
  boundedNumber(flowRate, 'flowRate', 1e-9, 100, .001);
  if (!Array.isArray(shelves) || !shelves.length || shelves.length > 16) throw new RangeError('Pass 1 to 16 shelves.');
  let { supplyHead } = options;
  const { loss = .25, retention = .4 } = options;
  boundedNumber(loss, 'loss', 0, 100, .25);
  boundedNumber(retention, 'retention', 0, 1, .4);
  if (supplyHead !== undefined) boundedNumber(supplyHead, 'supplyHead', -1000, 1000, 1);
  let upstream;
  const sections = shelves.map(shelf => {
    if (supplyHead === undefined) return survey(shelf, flowRate);
    if (upstream) {
      const kinetic = upstream.speed ** 2 / (2 * 9.81);
      const drop = Math.max(0, upstream.level - survey({ ...shelf, speed: upstream.speed }, flowRate).level);
      // Steeper impacts retain less downstream momentum.
      supplyHead = upstream.level + retention * kinetic * (kinetic / (kinetic + drop)) ** 2;
    }
    upstream = fromHead(shelf, flowRate, supplyHead, loss);
    return upstream;
  });
  const jets = [];
  const layers = [];
  for (const [index, section] of sections.entries()) {
    const landing = sections[index + 1]?.level ?? poolLevel;
    for (const span of section.spans) {
      jets.push(launch(section, landing, span));
      layers.push(index + 1 === sections.length ? 0 : index + 1);
    }
  }
  if (!jets.length || jets.length > 16) throw new RangeError('Use terrain with 1 to 16 wet spans.');
  return { jets, layers, sections, flowRate };
}
