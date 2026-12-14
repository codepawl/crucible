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

// Side of the active face and linked parts up to a border (#3752).

const CUBE_FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

// Faces: 0 is z=0, 1 is z=1, 2 is y=0, 3 is y=1, 4 is x=0, 5 is x=1. Vertex index is x + 2y + 4z.
function unitCube() {
  const positions = [];
  for (let index = 0; index < 8; index += 1) positions.push([index & 1, (index >> 1) & 1, (index >> 2) & 1]);
  return meshOf(positions, CUBE_FACES);
}

function markEdges(mesh, mark, pairs) {
  return applyMeshEdits(mesh, [{ op: 'mark_edge', edges: { edges: pairs }, ...mark }]).mesh;
}

// Four by two quads, faces 0 to 3 in the bottom row and 4 to 7 above; the left two columns take material slot 0, the right two slot 1.
function twoMaterialGrid({ withUvIslands = false } = {}) {
  const { positions, faces } = gridParts(4, 2);
  const cornerUv = [];
  faces.forEach((face, index) => {
    const shift = withUvIslands && index % 4 >= 2 ? 10 : 0;
    for (const vertex of face) cornerUv.push(positions[vertex][0] + shift, positions[vertex][1]);
  });
  const attributes = { face: { material_slot: { data: Uint8Array.from([0, 0, 1, 1, 0, 0, 1, 1]), size: 1 } } };
  if (withUvIslands) attributes.corner = { uv: { data: Float32Array.from(cornerUv), size: 2 } };
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions.flat()), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes });
}

const GRID_MIDDLE_SEAM = [[2, 7], [7, 12]];
const side = (axis, mode, active, extra = {}) => ({ side: { faces: [active] }, axis, mode, ...extra });

test('side selects the faces past, before or level with the active face along an axis', () => {
  const cube = unitCube();
  assert.deepEqual(faceRule(side('x', 'greater', 4))(cube), [0, 1, 2, 3, 5]);
  assert.deepEqual(faceRule(side('x', 'less', 5))(cube), [0, 1, 2, 3, 4]);
  assert.deepEqual(faceRule(side('x', 'aligned', 0))(cube), [0, 1, 2, 3]);
  assert.deepEqual(faceRule(side('z', 'aligned', 0))(cube), [0]);
  assert.deepEqual(faceRule(side('y', 'greater', 2))(cube), [0, 1, 3, 4, 5]);
  assert.deepEqual(faceRule(side('z', 'less', 1))(cube), [0, 2, 3, 4, 5]);
});

test('side threshold is the slack: past by more than it, or level within it', () => {
  const cube = unitCube();
  assert.deepEqual(faceRule(side('x', 'greater', 4, { threshold: 0.5 }))(cube), [5]);
  assert.deepEqual(faceRule(side('z', 'aligned', 0, { threshold: 0.6 }))(cube), [0, 2, 3, 4, 5]);
  assert.deepEqual(faceRule({ side: { faces: [4] } })(cube), [0, 1, 2, 3, 5]);
});

test('side refuses a bad axis, mode, threshold, field or active face and names the valid values', () => {
  const cube = unitCube();
  const bad = (rule, pattern) => assert.throws(() => selectFaces(cube, rule), pattern);
  bad(side('w', 'greater', 0), /side: axis must be one of x, y, z; got "w"/);
  bad(side('x', 'beyond', 0), /side: mode must be one of greater, less, aligned; got "beyond"/);
  bad(side('x', 'greater', 0, { threshold: -1 }), /side: threshold must be a number from 0 to 1000000; got -1/);
  bad(side('x', 'greater', 0, { threshold: 1e7 }), /side: threshold must be a number from 0 to 1000000/);
  bad({ side: { faces: [0] }, depth: 1 }, /side: unknown fields depth; this rule takes side, axis, mode, threshold/);
  bad({ side: { all: true } }, /side: the active face is the one face the inner rule selects, but it selects 6/);
  bad({ side: { faces: [] } }, /but it selects 0.*for example \{"faces":\[3\]\}/);
});

test('linked up to a material border stops where the slot changes', () => {
  const mesh = twoMaterialGrid();
  assert.deepEqual(faceRule({ linked: { faces: [0] } })(mesh), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'material' })(mesh), [0, 1, 4, 5]);
  assert.deepEqual(faceRule({ linked: { faces: [7] }, delimit: ['material'] })(mesh), [2, 3, 6, 7]);
  assert.deepEqual(faceRule({ linked: { faces: [0, 7] }, delimit: 'material' })(mesh), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('linked up to a seam or a sharp edge stops at the marked edges only', () => {
  const plain = twoMaterialGrid();
  const seamed = markEdges(plain, { seam: true }, GRID_MIDDLE_SEAM);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'seam' })(seamed), [0, 1, 4, 5]);
  assert.deepEqual(faceRule({ linked: { faces: [6] }, delimit: 'seam' })(seamed), [2, 3, 6, 7]);
  const sharpened = markEdges(plain, { sharp: true }, GRID_MIDDLE_SEAM);
  assert.deepEqual(faceRule({ linked: { faces: [3] }, delimit: 'sharp' })(sharpened), [2, 3, 6, 7]);
  assert.deepEqual(faceRule({ linked: { faces: [3] }, delimit: 'seam' })(markEdges(sharpened, { seam: true }, [[0, 1]])), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: ['seam', 'material'] })(seamed), [0, 1, 4, 5]);
});

test('linked with a seam on a cube cuts the top face off the sides', () => {
  const cube = markEdges(unitCube(), { seam: true }, [[2, 6], [6, 7], [7, 3], [3, 2]]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'seam' })(cube), [0, 1, 2, 4, 5]);
  assert.deepEqual(faceRule({ linked: { faces: [3] }, delimit: 'seam' })(cube), [3]);
  assert.deepEqual(faceRule({ linked: { faces: [0] } })(cube), [0, 1, 2, 3, 4, 5]);
});

test('linked up to a UV island border stops where the coordinates jump', () => {
  const mesh = twoMaterialGrid({ withUvIslands: true });
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'uv' })(mesh), [0, 1, 4, 5]);
  assert.deepEqual(faceRule({ linked: { faces: [2] }, delimit: 'uv' })(mesh), [2, 3, 6, 7]);
});

test('linked up to a normal angle splits a cube at its folds and joins a flat grid', () => {
  const cube = unitCube();
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'angle' })(cube), [0]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'angle', angle: 80 })(cube), [0]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'angle', angle: 100 })(cube), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(faceRule({ linked: { faces: [1] }, delimit: 'angle' })(grid(3, 1)), [0, 1, 2]);
});

test('linked with a delimiter refuses unknown names, stray fields and missing marks with the valid values', () => {
  const mesh = twoMaterialGrid();
  const bad = (rule, pattern) => assert.throws(() => selectFaces(mesh, rule), pattern);
  bad({ linked: { all: true }, delimit: 'crease' }, /linked: delimit must be one of seam, sharp, material, uv, angle; got "crease"/);
  bad({ linked: { all: true }, delimit: [] }, /linked: delimit takes one name or a list of at most 5 from seam, sharp, material, uv, angle/);
  bad({ linked: { all: true }, delimit: ['seam', 'sharp', 'material', 'uv', 'angle', 'seam'] }, /at most 5/);
  bad({ linked: { all: true }, delimit: 'material', angle: 10 }, /linked: angle only goes with delimit "angle"/);
  bad({ linked: { all: true }, angle: 10 }, /linked: angle only goes with delimit "angle"/);
  bad({ linked: { all: true }, delimit: 'angle', angle: 181 }, /linked: angle is degrees from 0 to 180; got 181/);
  bad({ linked: { all: true }, delimit: 'material', steps: 2 }, /linked: unknown fields steps; this rule takes linked, delimit, angle/);
  bad({ linked: { all: true }, delimit: 'seam' }, /linked: delimit "seam" needs seam marks on the mesh edges and this mesh has none/);
  bad({ linked: { all: true }, delimit: 'sharp' }, /delimit "sharp" needs sharp marks/);
  bad({ linked: { all: true }, delimit: 'uv' }, /delimit "uv" needs UV coordinates and this mesh has none/);
});

test('a delimited linked rule selects nothing from an empty seed', () => {
  const mesh = twoMaterialGrid();
  assert.deepEqual(faceRule({ linked: { faces: [] }, delimit: 'material' })(mesh), []);
});

test('linked up to a material border compares every pair of faces on an edge that three faces share', () => {
  const positions = [[0, 0, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1]];
  const faces = [[0, 1, 2], [0, 1, 3], [0, 1, 4]];
  const mesh = createMeshData({
    positions: new Float32Array(positions.flat()),
    faceOffsets: Uint32Array.from([0, 3, 6, 9]),
    cornerVertices: new Uint32Array(faces.flat()),
    attributes: { face: { material_slot: { data: Uint8Array.from([0, 1, 1]), size: 1 } } },
  });
  assert.deepEqual(faceRule({ linked: { faces: [1] }, delimit: 'material' })(mesh), [1, 2]);
  assert.deepEqual(faceRule({ linked: { faces: [2] }, delimit: 'material' })(mesh), [1, 2]);
  assert.deepEqual(faceRule({ linked: { faces: [0] }, delimit: 'material' })(mesh), [0]);
});
