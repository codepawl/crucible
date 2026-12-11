import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { box, cylinder } from '../src/geometry.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry, meshBounds, normalizeMeshStack, validateTopology, editMesh } from '../src/mesh.js';

const unitBox = () => meshFromGeometry(box(0, 1));
const run = (mesh, edit) => applyMeshEdits(mesh, [edit]).mesh;

// The unit box moved so that no corner sits on a mirror plane: x 1 to 2, y 0.25 to 1.25, z 1.75 to 2.75.
const offCentreBox = () => run(unitBox(), { op: 'translate', select: { all: true }, offset: [1.5, 0.75, 2.25] });

function pointsOf(mesh) {
  const points = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    points.push(Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3)).map(value => Math.round(value * 1e4) / 1e4).join(','));
  }
  return points.sort();
}

// Sum of signed tetrahedra against the origin: positive when every face points outward, and overlaps add up twice.
function signedVolume(mesh) {
  let volume = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const corners = [];
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) corners.push(mesh.cornerVertices[corner] * 3);
    const at = (index, axis) => mesh.positions[corners[index] + axis];
    for (let next = 1; next < corners.length - 1; next++) {
      const [ax, ay, az] = [at(0, 0), at(0, 1), at(0, 2)];
      const [bx, by, bz] = [at(next, 0), at(next, 1), at(next, 2)];
      const [cx, cy, cz] = [at(next + 1, 0), at(next + 1, 1), at(next + 1, 2)];
      volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
  }
  return volume;
}

const expectedPoints = (mesh, signs) => pointsOf({
  vertexCount: mesh.vertexCount * signs.length,
  positions: Float32Array.from(signs.flatMap(sign => Array.from(mesh.positions).map((value, index) => value * sign[index % 3]))),
});

test('mirror over one, two and three axes gives 2, 4 and 8 outward-facing copies of an off-centre box', () => {
  const source = offCentreBox();
  assert.equal(signedVolume(source).toFixed(6), '1.000000');
  const cases = [
    { axes: ['x'], copies: 2, signs: [[1, 1, 1], [-1, 1, 1]] },
    { axes: ['x', 'y'], copies: 4, signs: [[1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]] },
    { axes: ['z', 'x', 'y'], copies: 8, signs: [-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 1].map(z => [x, y, z]))) },
  ];
  for (const { axes, copies, signs } of cases) {
    const result = run(source, { op: 'mirror', axes });
    assert.equal(result.vertexCount, 8 * copies, `${axes} vertices`);
    assert.equal(result.faceCount, 6 * copies, `${axes} faces`);
    assert.deepEqual(pointsOf(result), expectedPoints(source, signs), `${axes} positions`);
    assert.equal(signedVolume(result).toFixed(6), copies.toFixed(6), `${axes} every face points outward`);
    validateTopology(editMesh(result));
  }
});

test('the axes of a mirror give the same mesh as mirroring once per axis', () => {
  const source = offCentreBox();
  const stepwise = applyMeshEdits(source, [{ op: 'mirror', axis: 'y' }, { op: 'mirror', axis: 'z' }]).mesh;
  const together = run(source, { op: 'mirror', axes: ['y', 'z'] });
  assert.deepEqual(Array.from(together.positions), Array.from(stepwise.positions));
  assert.deepEqual(Array.from(together.cornerVertices), Array.from(stepwise.cornerVertices));
});

test('merge welds the seam of a box that touches the planes, over one and two axes', () => {
  const corner = run(unitBox(), { op: 'translate', select: { all: true }, offset: [0.5, 0.5, 0.5] });
  const double = run(corner, { op: 'mirror', axes: ['x'] });
  assert.equal(double.vertexCount, 12);
  assert.equal(double.faceCount, 10);
  assert.equal(signedVolume(double).toFixed(6), '2.000000');
  const quad = run(corner, { op: 'mirror', axes: ['x', 'y'] });
  assert.equal(quad.vertexCount, 18);
  assert.equal(quad.faceCount, 16);
  assert.equal(signedVolume(quad).toFixed(6), '4.000000');
  validateTopology(editMesh(quad));
  const apart = run(corner, { op: 'mirror', axes: ['x'], merge: 0 });
  assert.equal(apart.vertexCount, 12, 'vertices exactly on the plane are still shared at merge 0');
  const farMerge = run(offCentreBox(), { op: 'mirror', axes: ['x'], merge: 0.001 });
  assert.equal(farMerge.vertexCount, 16, 'a box clear of the plane has no seam to weld');
});

// A box that crosses the x plane: x from -0.25 to 0.75.

const crossingBox = () => run(unitBox(), { op: 'translate', select: { all: true }, offset: [0.25, 0, 0] });

test('bisect cuts away the far side first, so a box crossing the plane does not overlap its mirror image', () => {
  const crossing = crossingBox();
  assert.equal(signedVolume(run(crossing, { op: 'mirror', axes: ['x'] })).toFixed(6), '2.000000', 'without bisect the overlap counts twice');
  const cut = run(crossing, { op: 'mirror', axes: ['x'], bisect: true });
  assert.equal(signedVolume(cut).toFixed(6), '1.500000');
  const bounds = meshBounds(cut);
  assert.deepEqual([bounds.min[0], bounds.max[0]], [-0.75, 0.75], 'the kept part x 0 to 0.75 and its image');
  assert.equal(cut.faceCount, 10, 'five faces of the cut box and five of its image');
  assert.equal(cut.vertexCount, 12);
  validateTopology(editMesh(cut));
  assert.equal(pointsOf(cut).filter(point => Number(point.split(',')[0]) === 0).length, 4, 'four seam vertices on the plane, shared');
});

test('flip keeps the other side of each plane when bisecting', () => {
  const crossing = crossingBox();
  const flipped = run(crossing, { op: 'mirror', axes: ['x'], bisect: true, flip: true });
  const bounds = meshBounds(flipped);
  assert.deepEqual([bounds.min[0], bounds.max[0]], [-0.25, 0.25]);
  assert.equal(signedVolume(flipped).toFixed(6), '0.500000');
  const corner = run(unitBox(), { op: 'translate', select: { all: true }, offset: [0.25, 0.25, 0] });
  const twoAxes = run(corner, { op: 'mirror', axes: ['x', 'y'], bisect: true });
  const twoBounds = meshBounds(twoAxes);
  assert.deepEqual([twoBounds.min[0], twoBounds.max[0], twoBounds.min[1], twoBounds.max[1]], [-0.75, 0.75, -0.75, 0.75]);
  assert.equal(signedVolume(twoAxes).toFixed(6), '2.250000', 'one 0.75 by 0.75 quarter, four times');
});

test('bisect names what to change when nothing is left on the kept side', () => {
  assert.throws(
    () => run(offCentreBox(), { op: 'mirror', axes: ['x'], bisect: true, flip: true }),
    /no face on the negative side of the x plane to keep\. Set flip to false or pick another axis/,
  );
});

test('mirror checks axes, axis and flip at the boundary', () => {
  const bad = (edit, pattern) => assert.throws(() => normalizeMeshStack([{ op: 'mirror', ...edit }]), pattern);
  bad({ axes: [] }, /axes: got \[\]; expected one to three different axes/);
  bad({ axes: ['x', 'x'] }, /expected one to three different axes/);
  bad({ axes: ['x', 'y', 'z', 'x'] }, /expected one to three different axes/);
  bad({ axes: ['w'] }, /expected one to three different axes/);
  bad({ axes: 'x' }, /expected one to three different axes/);
  bad({ axis: 'x', axes: ['y'] }, /left out when axis is given: pass axis for one plane or axes for one to three, not both/);
  bad({ bisect: 'yes' }, /bisect: got "yes"; expected true or false/);
  bad({ flip: true }, /flip.*used with bisect: true/);
  assert.deepEqual(normalizeMeshStack([{ op: 'mirror', axes: ['z', 'x'], bisect: true, flip: true }])[0].axes, ['z', 'x']);
});

test('recipes that use one axis and no new field keep the bytes they had before axes existed', () => {
  const fingerprint = mesh => createHash('sha256')
    .update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength))
    .update(Buffer.from(mesh.faceOffsets.buffer, mesh.faceOffsets.byteOffset, mesh.faceOffsets.byteLength))
    .update(Buffer.from(mesh.cornerVertices.buffer, mesh.cornerVertices.byteOffset, mesh.cornerVertices.byteLength))
    .update(JSON.stringify(Object.keys(mesh.attributes.face).sort()))
    .digest('hex').slice(0, 16);
  const shifted = run(unitBox(), { op: 'translate', select: { all: true }, offset: [0.5, 0.25, 0] });
  const drum = meshFromGeometry(cylinder(8, 0));
  // Computed from the code at origin/main before this change.
  assert.equal(fingerprint(run(shifted, { op: 'mirror' })), '1633dcdbade19a7a');
  assert.equal(fingerprint(run(shifted, { op: 'mirror', axis: 'y', merge: 0.3 })), '21ddd5d0e04015c2');
  assert.equal(fingerprint(run(drum, { op: 'mirror', axis: 'z' })), '846ce4fb4df68031');
  assert.equal(fingerprint(run(unitBox(), { op: 'edge_split' })), '63882095c50b7cc3');
  assert.equal(fingerprint(run(drum, { op: 'edge_split', angle: 60 })), '8bd31ee0072b0d12');
  assert.deepEqual(normalizeMeshStack([{ op: 'mirror' }]).map(({ name, ...node }) => node), [{ op: 'mirror', axis: 'x', merge: 0.001 }]);
  assert.deepEqual(normalizeMeshStack([{ op: 'edge_split' }]), [{ op: 'edge_split', angle: 30 }]);
});

// The box with its twelve edges un-marked, then the four edges around its top marked sharp.
function boxWithMarkedTop() {
  const smooth = run(unitBox(), { op: 'smooth_by_angle', angle: 180, ignoreSharp: true });
  const top = [];
  for (let vertex = 0; vertex < smooth.vertexCount; vertex++) if (smooth.positions[vertex * 3 + 1] > 0) top.push(vertex);
  const edges = [];
  for (const first of top) {
    for (const second of top) {
      const distance = Math.hypot(...[0, 1, 2].map(axis => smooth.positions[first * 3 + axis] - smooth.positions[second * 3 + axis]));
      if (first < second && Math.abs(distance - 1) < 1e-6) edges.push([first, second]);
    }
  }
  assert.equal(edges.length, 4);
  return run(smooth, { op: 'mark_edge', edges: { edges }, sharp: true });
}

test('edge_split with sharp splits exactly the marked edges, with or without an angle', () => {
  const marked = boxWithMarkedTop();
  assert.equal(marked.attributes.edge.sharp.data.reduce((total, flag) => total + flag, 0), 4);
  const onlyMarked = run(marked, { op: 'edge_split', sharp: true });
  assert.equal(onlyMarked.vertexCount, 12, 'the four top corners come apart from the sides, nothing else');
  assert.equal(onlyMarked.faceCount, 6);
  const withLooseAngle = run(marked, { op: 'edge_split', sharp: true, angle: 180 });
  assert.deepEqual(Array.from(withLooseAngle.positions), Array.from(onlyMarked.positions));
  const angleAlone = run(marked, { op: 'edge_split', angle: 180 });
  assert.equal(angleAlone.vertexCount, 8, 'without sharp the marks are ignored');
  const everyBend = run(marked, { op: 'edge_split', sharp: true, angle: 30 });
  assert.equal(everyBend.vertexCount, 24, 'the angle still splits the other bends too');
  const stacked = evaluateMeshStack(marked, [{ op: 'edge_split', sharp: true }]);
  assert.equal(stacked.mesh.vertexCount, 12);
});

test('edge_split with sharp and no marks leaves the mesh alone, and the boundary asks for a usable angle', () => {
  const smooth = run(unitBox(), { op: 'smooth_by_angle', angle: 180, ignoreSharp: true });
  assert.equal(run(smooth, { op: 'edge_split', sharp: true }).vertexCount, 8);
  assert.deepEqual(normalizeMeshStack([{ op: 'edge_split', sharp: true }]), [{ op: 'edge_split', sharp: true }]);
  assert.deepEqual(normalizeMeshStack([{ op: 'edge_split', sharp: true, angle: 10 }]), [{ op: 'edge_split', angle: 10, sharp: true }]);
  assert.deepEqual(normalizeMeshStack([{ op: 'edge_split', sharp: false }]), [{ op: 'edge_split', angle: 30 }]);
  assert.throws(() => normalizeMeshStack([{ op: 'edge_split', sharp: 1 }]), /sharp: got 1; expected true or false/);
  assert.throws(() => normalizeMeshStack([{ op: 'edge_split', sharp: true, angle: 200 }]), /angle/);
});

test('the Studio Modifiers panel offers the planes, the cut and the marked edges', async () => {
  const { MODIFIERS, modifierFieldValue, withModifierField } = await import('../src/studio-modifier-catalog.js');
  const planes = MODIFIERS.mirror.fields.find(field => field.key === 'axis');
  assert.equal(modifierFieldValue({ op: 'mirror', axis: 'z' }, planes), 'z');
  const both = withModifierField({ op: 'mirror', axis: 'z' }, 'mirror', planes, 'xz');
  assert.deepEqual(both, { op: 'mirror', axes: ['x', 'z'] });
  assert.equal(modifierFieldValue(both, planes), 'xz');
  assert.deepEqual(withModifierField(both, 'mirror', planes, 'y'), { op: 'mirror', axis: 'y' });
  assert.equal(modifierFieldValue({ op: 'mirror', axes: ['z', 'x'] }, planes), 'xz', 'axes an agent wrote in another order still match a choice');
  const bisect = MODIFIERS.mirror.fields.find(field => field.key === 'bisect');
  const cut = withModifierField(both, 'mirror', bisect, true);
  assert.equal(cut.bisect, true);
  assert.equal(MODIFIERS.mirror.fields.find(field => field.key === 'flip').visible(cut), true);
  assert.deepEqual(withModifierField({ ...cut, flip: true }, 'mirror', bisect, false), both, 'turning the cut off drops flip with it');
  normalizeMeshStack([cut]);
  const marked = MODIFIERS.edge_split.fields.find(field => field.key === 'sharp');
  assert.deepEqual(withModifierField({ op: 'edge_split', angle: 30 }, 'edge_split', marked, true), { op: 'edge_split', angle: 30, sharp: true });
});
