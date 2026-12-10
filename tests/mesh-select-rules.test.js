import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { PATTERN_SELECTION_NOTES } from '../src/mesh-select-rules.js';
import { getPatternRules, registerPatternRules } from '../src/mesh-select-hooks.js';
import { createMeshData } from '../src/mesh-data.js';
import { selectFaces, countSelected } from '../src/mesh-select.js';
import { selectEdges, edgeFaces } from '../src/mesh-bevel.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';

// Topology and pattern selection rules (#3873): loop, ring, linked, shrink, mirror, checker and random.

function meshOf(positionList, faceList) {
  const faceOffsets = new Uint32Array(faceList.length + 1);
  faceList.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({
    positions: new Float32Array(positionList.flat()),
    faceOffsets,
    cornerVertices: new Uint32Array(faceList.flat()),
  });
}

// A columns by rows grid of quads in the z = 0 plane: vertex (column, row) is row * (columns + 1) + column, face (column, row) is row * columns + column.
function gridParts(columns, rows, originX = 0) {
  const positions = [];
  for (let row = 0; row <= rows; row += 1) for (let column = 0; column <= columns; column += 1) positions.push([originX + column, row, 0]);
  const faces = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const corner = row * (columns + 1) + column;
      faces.push([corner, corner + 1, corner + columns + 2, corner + columns + 1]);
    }
  }
  return { positions, faces };
}

const grid = (columns = 4, rows = 4) => {
  const { positions, faces } = gridParts(columns, rows);
  return meshOf(positions, faces);
};

const indicesOf = mask => [...mask].flatMap((value, index) => (value ? [index] : []));
const faceRule = rule => mesh => indicesOf(selectFaces(mesh, rule));
const edgeIndices = (mesh, rule) => indicesOf(selectEdges(mesh, rule, edgeFaces(mesh)));
const edgeOf = (first, second) => ({ edges: [[first, second]] });

function cylinder(sides = 8) {
  const positions = [];
  for (let ring = 0; ring < 3; ring += 1) {
    for (let side = 0; side < sides; side += 1) positions.push([Math.cos(side / sides * Math.PI * 2), ring, Math.sin(side / sides * Math.PI * 2)]);
  }
  const faces = [];
  for (let band = 0; band < 2; band += 1) {
    for (let side = 0; side < sides; side += 1) {
      const next = (side + 1) % sides;
      faces.push([band * sides + side, band * sides + next, (band + 1) * sides + next, (band + 1) * sides + side]);
    }
  }
  faces.push([...Array(sides).keys()].reverse());
  faces.push([...Array(sides).keys()].map(side => 2 * sides + side));
  return meshOf(positions, faces);
}

test('an edge loop from an inner edge of a 4 by 4 grid selects the 4 edges of that row', () => {
  const mesh = grid();
  const loop = edgeIndices(mesh, { loop: edgeOf(11, 12) });
  assert.equal(loop.length, 4);
  const expected = edgeIndices(mesh, { edges: [[10, 11], [11, 12], [12, 13], [13, 14]] });
  assert.deepEqual(loop, expected);
});

test('an edge ring from the same edge selects the 5 parallel edges across the grid', () => {
  const mesh = grid();
  const ring = edgeIndices(mesh, { ring: edgeOf(11, 12) });
  assert.deepEqual(ring, edgeIndices(mesh, { edges: [0, 1, 2, 3, 4].map(row => [row * 5 + 1, row * 5 + 2]) }));
});

test('a loop around a cylinder closes, and a loop along it terminates at the cap', () => {
  const mesh = cylinder();
  assert.equal(edgeIndices(mesh, { loop: edgeOf(8, 9) }).length, 8);
  const along = edgeIndices(mesh, { loop: edgeOf(0, 8) });
  assert.equal(along.length, 2, 'the vertical loop runs ring 0 to ring 2 and stops at the cap corners');
});

test('a loop stops at a triangle', () => {
  const { positions, faces } = gridParts(4, 4);
  const [first, second, third, fourth] = faces[10];
  faces.splice(10, 1, [first, second, third], [first, third, fourth]);
  const mesh = meshOf(positions, faces);
  const loop = edgeIndices(mesh, { loop: edgeOf(10, 11) });
  assert.ok(loop.length < 4, `the row 2 loop is cut by the triangles, got ${loop.length} edges`);
});

test('a seed that selects nothing gives an empty edge selection', () => {
  const mesh = grid();
  assert.deepEqual(edgeIndices(mesh, { loop: { boundaryOf: { faces: [] } } }), []);
  assert.deepEqual(edgeIndices(mesh, { ring: { boundaryOf: { faces: [] } } }), []);
});

test('linked selects exactly the island that holds the seed', () => {
  const first = gridParts(2, 2);
  const second = gridParts(2, 2, 10);
  const mesh = meshOf([...first.positions, ...second.positions], [...first.faces, ...second.faces.map(face => face.map(vertex => vertex + 9))]);
  assert.deepEqual(faceRule({ linked: { faces: [1] } })(mesh), [0, 1, 2, 3]);
  assert.deepEqual(faceRule({ linked: { faces: [6] } })(mesh), [4, 5, 6, 7]);
  assert.deepEqual(faceRule({ linked: { faces: [] } })(mesh), []);
});

test('grow adds the faces that share an edge and shrink undoes it on an interior region', () => {
  const mesh = grid();
  const grown = faceRule({ grow: { faces: [5] }, steps: 1 })(mesh);
  assert.deepEqual(grown, [1, 4, 5, 6, 9]);
  assert.deepEqual(faceRule({ shrink: { grow: { faces: [5] }, steps: 1 } })(mesh), [5]);
  assert.deepEqual(faceRule({ shrink: { grow: { faces: [5] }, steps: 1 }, steps: 1 })(mesh), [5]);
  assert.deepEqual(faceRule({ shrink: { faces: [5] } })(mesh), [], 'a lone face touches unselected faces, so it shrinks away');
  assert.deepEqual(faceRule({ shrink: { all: true } })(mesh), [5, 6, 9, 10], 'the outer ring of a grid touches an open edge');
});

test('mirror selects the partner faces and counts the faces without one', () => {
  const mesh = grid();
  const report = {};
  const left = selectFaces(mesh, { mirror: { inside: { min: [0, 0, 0], max: [1.9, 4, 0] } }, axis: 'x', at: 2 }, report);
  assert.deepEqual(indicesOf(left), [2, 3, 6, 7, 10, 11, 14, 15]);
  assert.equal(report.mirrorUnmatched, 0);

  const skewed = grid();
  skewed.positions[4 * 3] = 4.5;
  const skewedReport = {};
  const partners = selectFaces(skewed, { mirror: { faces: [0, 4] }, axis: 'x', at: 2 }, skewedReport);
  assert.deepEqual(indicesOf(partners), [7]);
  assert.equal(skewedReport.mirrorUnmatched, 1);
  assert.equal(countSelected(partners), 1);
});

test('checker keeps every Nth selected face in index order', () => {
  const mesh = grid();
  assert.equal(countSelected(selectFaces(mesh, { checker: { all: true }, every: 2 })), 8);
  const odd = faceRule({ checker: { all: true }, every: 2, offset: 1 })(mesh);
  assert.deepEqual(odd, [1, 3, 5, 7, 9, 11, 13, 15]);
  assert.deepEqual(faceRule({ checker: { faces: [3, 5, 6, 9] }, every: 2 })(mesh), [3, 6]);
  assert.equal(edgeIndices(mesh, { checker: { all: true }, every: 3 }).length, Math.ceil(edgeIndices(mesh, { all: true }).length / 3));
});

test('random with one seed is identical across runs and ratio 0.25 of 1000 faces stays in a band', () => {
  const mesh = grid(40, 25);
  const rule = { random: { all: true }, ratio: 0.25, seed: 7 };
  const first = selectFaces(mesh, rule);
  assert.deepEqual(selectFaces(mesh, rule), first);
  const count = countSelected(first);
  assert.ok(count >= 200 && count <= 300, `0.25 of 1000 faces gave ${count}; the band is 200 to 300`);
  assert.notDeepEqual(selectFaces(mesh, { ...rule, seed: 8 }), first);
  assert.equal(countSelected(selectFaces(mesh, { random: { all: true }, ratio: 0, seed: 1 })), 0);
  assert.equal(countSelected(selectFaces(mesh, { random: { all: true }, ratio: 1, seed: 1 })), 1000);
});

test('bad input is refused with the rule, the value and the allowed range', () => {
  const mesh = grid();
  const refuse = (rule, pattern) => assert.throws(() => selectFaces(mesh, rule), pattern);
  refuse({ shrink: { all: true }, steps: 0 }, /shrink: steps must be a whole number from 1 to 64; got 0/);
  refuse({ shrink: { all: true }, steps: 65 }, /from 1 to 64; got 65/);
  refuse({ random: { all: true }, ratio: 2 }, /random: ratio must be a number from 0 to 1.*got 2/);
  refuse({ random: { all: true }, ratio: 0.5, seed: 1.5 }, /random: seed must be a whole number/);
  refuse({ mirror: { all: true }, axis: 'w' }, /mirror: axis must be one of x, y, z; got "w"/);
  refuse({ mirror: { all: true }, tolerance: 0 }, /mirror: tolerance must be a number from/);
  refuse({ checker: { all: true }, every: 0 }, /checker: every must be a whole number from 1 to 1000000; got 0/);
  refuse({ checker: { all: true }, every: 2, offset: 2 }, /checker: offset must be a whole number from 0 to 1; got 2/);
  refuse({ linked: { all: true }, steps: 2 }, /linked: unknown fields steps/);
  assert.throws(() => selectEdges(mesh, { random: { all: true } }, edgeFaces(mesh)), /random: ratio/);
});

test('a delete edit runs on a checker rule end to end', () => {
  const { mesh, results } = applyMeshEdits(grid(), [{ op: 'delete', select: { checker: { all: true }, every: 2 } }]);
  assert.equal(mesh.faceCount, 8);
  assert.ok(results.length === 1);
});

test('the core capabilities name the rules in one short line and the notes carry the fields', () => {
  const notes = AGENT_SCENE_CAPABILITIES.meshEdits.selections;
  for (const word of ['linked', 'shrink', 'mirror', 'loop', 'ring', 'checker', 'random']) assert.ok(notes.includes(word), word);
  assert.ok(!notes.includes(PATTERN_SELECTION_NOTES));
  assert.match(PATTERN_SELECTION_NOTES, /no face loop rule/);
});

test('edge rules nested deeper than 16 are refused instead of overflowing the stack', () => {
  const mesh = grid();
  let rule = { all: true };
  for (let level = 0; level < 3000; level += 1) rule = { checker: rule };
  assert.throws(() => selectEdges(mesh, rule, edgeFaces(mesh)), /nesting deeper than 16/);
  let allowed = { all: true };
  for (let level = 0; level < 16; level += 1) allowed = { checker: allowed, every: 1 };
  assert.doesNotThrow(() => selectEdges(mesh, allowed, edgeFaces(mesh)));
});

test('a rule without the registered module says how to load it', () => {
  const registered = getPatternRules();
  registerPatternRules(null);
  try {
    assert.throws(() => selectFaces(grid(), { checker: { all: true } }), /"checker" needs the mesh module/);
    assert.throws(() => selectEdges(grid(), { loop: { all: true } }, edgeFaces(grid())), /"loop" needs the mesh module/);
  } finally {
    registerPatternRules(registered);
  }
});

test('a scene_apply edit with a new rule works when only the lazy mesh module is loaded', () => {
  const script = `
    import { createAgentScene } from '${new URL('../src/agent-scene.js', import.meta.url).href}';
    import { loadAgentSceneModules } from '${new URL('../src/agent-scene-modules.js', import.meta.url).href}';
    const recipe = { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 } }], materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }], nodes: [{ id: 'body', geometry: 'block', material: 'plain' }] };
    await loadAgentSceneModules(recipe);
    const scene = createAgentScene(recipe);
    const operation = { type: 'edit-mesh', geometry: 'block', edits: [{ op: 'delete', select: { checker: { all: true }, every: 2 } }] };
    await loadAgentSceneModules(operation);
    await scene.apply([operation], { expectedRevision: 0 });
    console.log('ok');
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ok/);
});
