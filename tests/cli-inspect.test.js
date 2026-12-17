import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportGlb } from '../src/export.js';
import { parseObj } from '../src/import-mesh.js';
import { INSPECT_USAGE, parseInspectArguments } from '../bin/crucible-inspect.mjs';

const crucibleCommand = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crucible.mjs');

const CUBE_CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const CUBE_FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

// One cube as OBJ lines named `name`, moved by `shift` along x. `faces` replaces the sides, and `firstVertex` is the 1-based index of its first corner.
function cubeLines(name, { shift = 0, faces = CUBE_FACES, firstVertex = 1 } = {}) {
  const corners = CUBE_CORNERS.map(([x, y, z]) => `v ${x + shift} ${y} ${z}`);
  const sides = faces.map(face => `f ${face.map(index => index + firstVertex).join(' ')}`);
  return [`o ${name}`, ...corners, ...sides];
}

const cubeObj = () => `${cubeLines('cube').join('\n')}\n`;
const holeObj = () => `${cubeLines('cube', { faces: CUBE_FACES.slice(1) }).join('\n')}\n`;
const insideOutObj = () => `${cubeLines('cube', { faces: CUBE_FACES.map(face => [...face].reverse()) }).join('\n')}\n`;
const twoObjectsObj = () => `${[...cubeLines('good'), ...cubeLines('open', { shift: 5, faces: CUBE_FACES.slice(1), firstVertex: 9 })].join('\n')}\n`;

function stlOf(faces) {
  const triangles = faces.flatMap(([first, second, third, fourth]) => [[first, second, third], [first, third, fourth]]);
  const facets = triangles.map(corners => `facet normal 0 0 0\nouter loop\n${corners.map(index => `vertex ${CUBE_CORNERS[index].join(' ')}`).join('\n')}\nendloop\nendfacet`);
  return `solid part\n${facets.join('\n')}\nendsolid part\n`;
}

function runInspect(argumentList, workingDirectory) {
  const finished = spawnSync(process.execPath, [crucibleCommand, 'inspect', ...argumentList], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: { ...process.env, CRUCIBLE_NO_PROMO: '1' },
  });
  return { code: finished.status, out: finished.stdout, err: finished.stderr };
}

async function withFiles(files, run) {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-inspect-'));
  try {
    for (const [name, content] of Object.entries(files)) await writeFile(join(folder, name), content);
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test('a sound cube file exits 0, says sound and lists its values', async () => {
  await withFiles({ 'cube.obj': cubeObj() }, async folder => {
    const { code, out, err } = runInspect(['cube.obj'], folder);
    assert.equal(code, 0);
    assert.equal(err, '');
    const lines = out.split('\n');
    assert.equal(lines[0], 'sound');
    assert.match(out, /^ {2}vertices +8$/m);
    assert.match(out, /^ {2}faces +6$/m);
    assert.match(out, /^ {2}volume +1$/m);
    assert.doesNotMatch(out, /Problems/);
    assert.doesNotMatch(out, /\u001b/);
  });
});

test('an STL file is read through its extension', async () => {
  await withFiles({ 'cube.stl': stlOf(CUBE_FACES) }, async folder => {
    const { code, out } = runInspect(['cube.stl'], folder);
    assert.equal(code, 0);
    assert.equal(out.split('\n')[0], 'sound');
    assert.match(out, /^ {2}vertices +8$/m);
  });
});

test('a file with a hole names the boundary edges with their count and exits 0 without --strict', async () => {
  await withFiles({ 'hole.obj': holeObj() }, async folder => {
    const { code, out } = runInspect(['hole.obj'], folder);
    assert.equal(code, 0);
    assert.equal(out.split('\n')[0], '0 problems, 1 warning');
    assert.match(out, /^ {2}boundary edges +4$/m);
    assert.match(out, /^ {2}warning +4 boundary-edge: .*fill_holes/m);
    assert.match(out, /^ {2}volume +none, the surface is not closed$/m);
  });
});

test('--strict turns a warning into exit 1', async () => {
  await withFiles({ 'hole.obj': holeObj() }, async folder => {
    const { code, out } = runInspect(['hole.obj', '--strict'], folder);
    assert.equal(code, 1);
    assert.equal(out.split('\n')[0], '0 problems, 1 warning');
  });
});

test('an inside-out cube is a problem and exits 1 without --strict', async () => {
  await withFiles({ 'inside.obj': insideOutObj() }, async folder => {
    const { code, out } = runInspect(['inside.obj'], folder);
    assert.equal(code, 1);
    assert.equal(out.split('\n')[0], '1 problem, 0 warnings');
    assert.match(out, /^ {2}error +1 inverted-part: .*flip_normals/m);
    assert.match(out, /^ {2}volume +-1$/m);
  });
});

test('--json prints one object with the same numbers as the plain output', async () => {
  await withFiles({ 'hole.obj': holeObj() }, async folder => {
    const plain = runInspect(['hole.obj'], folder).out;
    const json = runInspect(['hole.obj', '--json'], folder);
    assert.equal(json.code, 0);
    const result = JSON.parse(json.out);
    assert.equal(json.out.trim().split('\n').length, 1);
    assert.equal(result.ok, true);
    assert.equal(result.errors, 0);
    assert.equal(result.warnings, 1);
    assert.equal(result.values.boundaryEdges, 4);
    assert.deepEqual(result.problems.map(problem => [problem.kind, problem.severity, problem.count]), [['boundary-edge', 'warning', 4]]);
    assert.match(plain, new RegExp(`^ {2}vertices +${result.values.vertices}$`, 'm'));
    assert.match(plain, new RegExp(`^ {2}surface area +${result.values.surfaceArea}$`, 'm'));
    assert.match(plain, new RegExp(`^ {2}boundary edges +${result.values.boundaryEdges}$`, 'm'));
  });
});

test('--json carries the exit code of the verdict', async () => {
  await withFiles({ 'inside.obj': insideOutObj() }, async folder => {
    const { code, out } = runInspect(['inside.obj', '--json'], folder);
    assert.equal(code, 1);
    assert.equal(JSON.parse(out).ok, false);
  });
});

test('--max-problems lists that many and says how many more there are', async () => {
  const lines = cubeLines('cube', { faces: [...CUBE_FACES, [0, 1, 8]] });
  lines.splice(CUBE_CORNERS.length + 1, 0, 'v 0.5 -1 0.5');
  const nonManifoldAndOpen = `${lines.join('\n')}\n`;
  await withFiles({ 'many.obj': nonManifoldAndOpen }, async folder => {
    const all = runInspect(['many.obj'], folder);
    assert.equal(all.code, 1);
    assert.match(all.out, /non-manifold-edge/);
    assert.doesNotMatch(all.out, /more; raise --max-problems/);
    const capped = runInspect(['many.obj', '--max-problems', '1'], folder);
    assert.equal(capped.code, 1);
    assert.match(capped.out, /non-manifold-edge/);
    assert.doesNotMatch(capped.out, /boundary-edge:/);
    assert.match(capped.out, /and 1 more; raise --max-problems to list them\./);
  });
});

test('a file with several objects reports each one and a total, and exits by the worst', async () => {
  await withFiles({ 'two.obj': twoObjectsObj() }, async folder => {
    const plain = runInspect(['two.obj'], folder);
    assert.equal(plain.code, 0);
    assert.equal(plain.out.split('\n')[0], '0 problems, 1 warning');
    assert.match(plain.out, /^two\.obj, 2 objects$/m);
    assert.match(plain.out, /^good: sound$/m);
    assert.match(plain.out, /^open: 0 problems, 1 warning$/m);
    assert.match(plain.out, /^ {2}vertices +16$/m);
    assert.match(plain.out, /^ {2}size \(x y z\) +6 x 1 x 1$/m);
    const strict = runInspect(['two.obj', '--strict', '--json'], folder);
    assert.equal(strict.code, 1);
    const result = JSON.parse(strict.out);
    assert.deepEqual(result.objects.map(object => [object.name, object.warnings]), [['good', 0], ['open', 1]]);
    assert.equal(result.values.boundaryEdges, 4);
  });
});

test('a GLB file is read and a glTF that points outside itself is refused', async () => {
  const glb = Buffer.from(exportGlb(parseObj(cubeObj(), {})));
  const outside = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'http://example.com/data.bin', byteLength: 4 }] });
  await withFiles({ 'cube.glb': glb, 'remote.gltf': outside }, async folder => {
    const sound = runInspect(['cube.glb'], folder);
    assert.equal(sound.code, 0);
    assert.equal(sound.out.split('\n')[0], 'sound');
    const refused = runInspect(['remote.gltf'], folder);
    assert.equal(refused.code, 2);
    assert.match(refused.err, /remote\.gltf: it points at the outside file "http:\/\/example\.com\/data\.bin"; embed the data/);
  });
});

test('a missing file, an unknown extension, a 3MF file and a malformed file exit 2 with what failed and what to pass', async () => {
  await withFiles({ 'part.xyz': 'v 0 0 0', 'part.3mf': 'x', 'bad.obj': 'v 0 0 0\nf 1 2\n' }, async folder => {
    const missing = runInspect(['absent.obj'], folder);
    assert.equal(missing.code, 2);
    assert.equal(missing.out, '');
    assert.match(missing.err, /absent\.obj: no such file; pass the path of an OBJ, STL, PLY, GLB, glTF or \.cru scene file\./);
    const unknown = runInspect(['part.xyz'], folder);
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /part\.xyz: "\.xyz" is not a mesh or scene format; pass an OBJ, STL, PLY, GLB, glTF, \.cru or \.json file/);
    const threeMf = runInspect(['part.3mf'], folder);
    assert.equal(threeMf.code, 2);
    assert.match(threeMf.err, /3MF input is not supported yet/);
    const malformed = runInspect(['bad.obj'], folder);
    assert.equal(malformed.code, 2);
    assert.match(malformed.err, /bad\.obj: OBJ line 2: a face "f" needs at least 3 vertices, found 2\./);
  });
});

test('a file over the size limit exits 2 before it is read', async () => {
  await withFiles({ 'big.obj': '' }, async folder => {
    await truncate(join(folder, 'big.obj'), 256 * 1024 * 1024 + 1);
    const { code, err } = runInspect(['big.obj'], folder);
    assert.equal(code, 2);
    assert.match(err, /big\.obj: the file is 268435457 bytes, above the 268435456 byte limit; split or simplify the mesh first\./);
  });
});

test('usage mistakes exit 2 and print the usage', async () => {
  await withFiles({ 'cube.obj': cubeObj() }, async folder => {
    for (const argumentList of [[], ['cube.obj', '--max-problems', '0'], ['cube.obj', '--max-problems'], ['cube.obj', '--colour'], ['cube.obj', 'cube.obj']]) {
      const { code, err } = runInspect(argumentList, folder);
      assert.equal(code, 2, argumentList.join(' '));
      assert.match(err, /^crucible inspect: /);
    }
    assert.match(runInspect(['cube.obj', '--max-problems', '0'], folder).err, /Usage: crucible inspect/);
  });
});

test('--help and the main help list the command', async () => {
  const help = runInspect(['--help'], tmpdir());
  assert.equal(help.code, 0);
  assert.equal(help.out.trim(), INSPECT_USAGE);
  assert.match(help.out, /Exit code: 0 when sound, 1 when a problem is found/);
  const main = spawnSync(process.execPath, [crucibleCommand, '--help'], { encoding: 'utf8', env: { ...process.env, CRUCIBLE_NO_PROMO: '1' } });
  assert.match(main.stdout, /crucible inspect <file> \[--json\] \[--strict\] \[--max-problems <n>\]/);
});

test('parseInspectArguments keeps the defaults and reads the flags', () => {
  assert.deepEqual(parseInspectArguments(['a.obj']), { input: 'a.obj', maxProblems: 20 });
  assert.deepEqual(parseInspectArguments(['--strict', 'a.obj', '--max-problems', '3', '--json']), { input: 'a.obj', maxProblems: 3, strict: true, json: true });
});

test('a .cru v2 scene and a legacy .json v1 scene are both inspected', async () => {
  const v2Scene = JSON.stringify({
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'crate', geo: { type: 'box', width: 1, height: 1, depth: 1, bevel: 0 }, translation: [0, 0.5, 0] }],
  });
  const v1Scene = JSON.stringify({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.6, 0.6, 0.6] }],
    nodes: [{ id: 'crate', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] }],
  });
  await withFiles({ 'scene.cru': v2Scene, 'legacy.json': v1Scene }, async folder => {
    const cruResult = runInspect(['scene.cru', '--json'], folder);
    assert.equal(cruResult.code, 0, cruResult.err);
    const parsedCru = JSON.parse(cruResult.out);
    assert.equal(parsedCru.format, 'crucible.scene');
    assert.equal(parsedCru.ok, true);
    assert.equal(parsedCru.counts.nodes, 1);

    const jsonResult = runInspect(['legacy.json', '--json'], folder);
    assert.equal(jsonResult.code, 0, jsonResult.err);
    const parsedJson = JSON.parse(jsonResult.out);
    assert.equal(parsedJson.format, 'crucible.scene');
    assert.equal(parsedJson.ok, true);
    assert.equal(parsedJson.counts.nodes, 1);
  });
});
