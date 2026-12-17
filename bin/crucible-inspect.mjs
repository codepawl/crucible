// `crucible inspect`: tells you whether a mesh file is sound, with the numbers behind the answer (docs/cli-agent.md).
// Pure Node: it reads the file with the library's mesh readers and runs the same mesh check Studio and the agent tools use.
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function transformedPoint(positions, offset, matrix) {
  const [x, y, z] = [positions[offset], positions[offset + 1], positions[offset + 2]];
  if (!matrix) return [x, y, z];
  return [0, 1, 2].map(row => matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row]);
}

export function mergeParts(parts) {
  const positions = new Float32Array(parts.reduce((total, part) => total + part.geometry.positions.length, 0));
  const indices = new Uint32Array(parts.reduce((total, part) => total + part.geometry.indices.length, 0));
  let positionOffset = 0;
  let indexOffset = 0;
  for (const { geometry, matrix } of parts) {
    const vertexBase = positionOffset / 3;
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      positions.set(transformedPoint(geometry.positions, offset, matrix), positionOffset);
      positionOffset += 3;
    }
    for (const index of geometry.indices) {
      indices[indexOffset] = index + vertexBase;
      indexOffset += 1;
    }
  }
  return { positions, indices };
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MESH_EXTENSIONS = Object.freeze(['obj', 'stl', 'ply', 'glb', 'gltf']);
const SCENE_EXTENSIONS = Object.freeze(['cru', 'json']);
// The same limit `crucible convert` uses; the readers then apply their own vertex and triangle limits.
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_PROBLEMS = 20;
const MAX_PROBLEMS_LIMIT = 1000;
const GLB_HEADER_BYTES = 12;
const GLB_CHUNK_HEADER_BYTES = 8;
const VALUE_FLAGS = Object.freeze(['--max-problems', '--linter']);
const SWITCH_FLAGS = Object.freeze(['--json', '--strict', '--help', '-h']);

export const INSPECT_USAGE = `Usage: crucible inspect <file> [--json] [--strict] [--max-problems <n>] [--linter on|off]
Tells you whether an OBJ, STL, PLY, GLB, glTF mesh or a crucible.scene (.cru or .json) file is sound: the verdict, the numbers behind it, and what to fix.
  --json          print the result as one JSON object and nothing else
  --strict        count warnings as failures too (an open surface, a loose vertex, or a linter warning)
  --max-problems  list at most this many problems and warnings (default ${DEFAULT_MAX_PROBLEMS})
  --linter        enable or disable the geometry linter gate (on or off, default on for .cru / scene JSON)
Lengths, areas and volumes are in the unit of the file. A file with several objects is reported per object and as a total.
Exit code: 0 when sound, 1 when a problem is found (with --strict, also a warning), 2 when the command or the file cannot be used.
Examples:
  crucible inspect part.obj
  crucible inspect scene.glb --strict --json
  crucible inspect scene.cru --json --max-problems 5`;

class InspectError extends Error {}

export function parseInspectArguments(argumentList) {
  const options = { input: null, maxProblems: DEFAULT_MAX_PROBLEMS };
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (SWITCH_FLAGS.includes(argument)) {
      options[argument === '-h' ? 'help' : argument.slice(2)] = true;
    } else if (VALUE_FLAGS.includes(argument)) {
      const value = argumentList[index + 1];
      if (value === undefined || value.startsWith('--')) throw new InspectError(`${argument}: pass a value, such as ${argument} ${argument === '--linter' ? 'on' : '5'}.`);
      if (argument === '--linter') {
        if (!['on', 'off'].includes(value)) {
          throw new InspectError(`--linter is ${value}; pass on or off.`);
        }
        options.linter = value === 'on';
      } else {
        options.maxProblems = parseMaxProblems(value);
      }
      index += 1;
    } else if (argument.startsWith('-')) {
      throw new InspectError(`${argument}: unknown option; crucible inspect takes ${[...VALUE_FLAGS, ...SWITCH_FLAGS].join(', ')}.`);
    } else if (options.input === null) {
      options.input = argument;
    } else {
      throw new InspectError(`${argument}: inspect one file at a time; pass the others in separate runs.`);
    }
  }
  return options;
}

function parseMaxProblems(text) {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(value >= 1 && value <= MAX_PROBLEMS_LIMIT)) throw new InspectError(`--max-problems is ${text}; pass a whole number from 1 to ${MAX_PROBLEMS_LIMIT}, such as --max-problems 5.`);
  return value;
}

async function readInput(inputPath) {
  let handle;
  try {
    handle = await open(inputPath, 'r');
  } catch {
    throw new InspectError(`${inputPath}: no such file; pass the path of an OBJ, STL, PLY, GLB, glTF or .cru scene file.`);
  }
  // The size check and the read use one open handle, so the file cannot be swapped between them.
  try {
    const details = await handle.stat();
    if (!details.isFile()) throw new InspectError(`${inputPath}: this is not a file; pass the path of an OBJ, STL, PLY, GLB, glTF or .cru scene file.`);
    if (details.size > MAX_INPUT_BYTES) throw new InspectError(`${inputPath}: the file is ${details.size} bytes, above the ${MAX_INPUT_BYTES} byte limit; split or simplify the mesh first.`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

// A published package carries build/*.js; a source checkout runs src/*.js directly.
async function loadLibraryModule(name) {
  const built = join(packageRoot, 'build', name);
  return import(pathToFileURL(existsSync(built) ? built : join(packageRoot, 'src', name)).href);
}

function gltfDocumentText(bytes) {
  const isBinary = bytes.subarray(0, 4).toString('latin1') === 'glTF';
  if (!isBinary) return bytes.toString('utf8');
  const jsonLength = bytes.readUInt32LE(GLB_HEADER_BYTES);
  const start = GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES;
  return bytes.subarray(start, start + jsonLength).toString('utf8');
}

// Only data held inside the file is read; a path or an address would make the reader fetch or open something else.
function rejectOutsideReferences(bytes, name) {
  let document;
  try {
    document = JSON.parse(gltfDocumentText(bytes));
  } catch {
    throw new InspectError(`${name}: this is not a readable glTF or GLB file; export it again or check its extension.`);
  }
  for (const entry of [...(document.buffers ?? []), ...(document.images ?? [])]) {
    if (typeof entry.uri === 'string' && !entry.uri.startsWith('data:')) {
      throw new InspectError(`${name}: it points at the outside file "${entry.uri}"; embed the data (export a GLB) so the file is read alone.`);
    }
  }
}

async function readParts(extension, bytes, name) {
  try {
    if (extension === 'glb' || extension === 'gltf') {
      rejectOutsideReferences(bytes, name);
      const { parseGltf } = await loadLibraryModule('gltf.js');
      return (await parseGltf(new Uint8Array(bytes).buffer, { textures: false })).parts;
    }
    const { parseObj, parsePly, parseStl } = await loadLibraryModule('import-mesh.js');
    return { obj: parseObj, stl: parseStl, ply: parsePly }[extension](bytes, { name: name.replace(/\.[^.]*$/, '') || 'mesh' });
  } catch (failure) {
    if (failure instanceof InspectError) throw failure;
    throw new InspectError(`${name}: ${failure.message}`);
  }
}

function checkExtension(inputPath) {
  const extension = extname(inputPath).slice(1).toLowerCase();
  if (extension === '3mf') throw new InspectError(`${basename(inputPath)}: 3MF input is not supported yet; pass an OBJ, STL, PLY, GLB or glTF file.`);
  if (!MESH_EXTENSIONS.includes(extension) && !SCENE_EXTENSIONS.includes(extension)) {
    throw new InspectError(`${basename(inputPath)}: "${extension ? `.${extension}` : 'no extension'}" is not a mesh or scene format; pass an OBJ, STL, PLY, GLB, glTF, .cru or .json file, or rename the file to match its content.`);
  }
  return extension;
}

async function loadLinterModule() {
  const packageEntry = join(packageRoot, 'packages', 'linter', 'index.mjs');
  return import(pathToFileURL(packageEntry).href);
}

async function inspectSceneJson(name, bytes, options) {
  let recipe;
  try {
    recipe = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InspectError(`${name}: this is not valid JSON.`);
  }
  if (!recipe || typeof recipe !== 'object' || recipe.format !== 'crucible.scene') {
    throw new InspectError(`${name}: expected a crucible.scene (.cru or .json) recipe with "format": "crucible.scene".`);
  }
  const { createAgentScene, loadAgentSceneModules, loadMeshBooleans, needsMeshBooleans } = await loadLibraryModule('agent-scene.js');
  await loadAgentSceneModules(recipe);
  if (needsMeshBooleans(recipe)) {
    await loadMeshBooleans();
  }
  const linterEnabled = options.linter !== false;
  const maxFindings = Math.min(options.maxProblems ?? DEFAULT_MAX_PROBLEMS, MAX_PROBLEMS_LIMIT);
  const { runSceneGate, compileScene, createSceneBvhCache } = await loadLinterModule();
  let scene = null;
  try {
    scene = createAgentScene(recipe, {}, { bvhCache: createSceneBvhCache() });
  } catch (failure) {
    const compilerReport = compileScene({ recipe, parts: [] }, { maxFindings });
    if (compilerReport.findings.length === 0) {
      throw new InspectError(`${name}: ${failure.message}`);
    }
    return {
      file: name,
      format: 'crucible.scene',
      ok: false,
      errors: compilerReport.counts.errors,
      warnings: compilerReport.counts.warnings,
      lint: compilerReport,
      problems: compilerReport.findings.map(finding => ({ kind: finding.code, severity: finding.severity, count: 1, fix: finding.fix_hint ?? finding.message })),
      objects: [],
    };
  }
  const lint = linterEnabled
    ? runSceneGate({ recipe: scene.exportRecipe(), parts: scene.parts, revision: scene.revision, bvhCache: scene.bvhCache }, { maxFindings })
    : { ok: true, stage: 'gate', counts: { errors: 0, warnings: 0, info: 0, suppressed: 0, truncated: 0 }, findings: [] };
  const problems = lint.findings.map(finding => ({
    kind: finding.code,
    severity: finding.severity,
    count: 1,
    node_id: finding.node_id,
    fix: finding.fix_hint ?? finding.message,
  }));
  const inspection = scene.inspect();
  return {
    file: name,
    format: 'crucible.scene',
    ok: lint.ok,
    errors: lint.counts.errors,
    warnings: lint.counts.warnings,
    counts: inspection.counts,
    lint,
    problems,
    objects: [],
  };
}

function describeProblem({ kind, severity, count, fix }) {
  return { kind, severity, count, fix };
}

function inspectObject({ name, mesh, lintMeshWithValues }) {
  const report = lintMeshWithValues(mesh, { topology: false });
  const problems = report.problems.map(describeProblem);
  const errors = problems.filter(problem => problem.severity === 'error').length;
  return { name, ok: report.ok, errors, warnings: report.warnings, values: report.values, problems, bounds: report.bounds };
}

const SUMMED_VALUES = Object.freeze(['vertices', 'edges', 'faces', 'triangles', 'quads', 'ngons', 'parts', 'looseVertices', 'boundaryEdges', 'nonManifoldEdges',
  'nonManifoldVertices', 'degenerateFaces', 'duplicateVertices', 'inconsistentEdges', 'invertedParts', 'surfaceArea']);

function sizeOfUnion(objects) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { bounds } of objects) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], bounds.min[axis]);
      high[axis] = Math.max(high[axis], bounds.max[axis]);
    }
  }
  return high.map((value, axis) => Number((value - low[axis]).toPrecision(6)));
}

function totalValues(objects) {
  if (objects.length === 1) return objects[0].values;
  const totals = {};
  for (const name of SUMMED_VALUES) totals[name] = Number(objects.reduce((sum, object) => sum + object.values[name], 0).toPrecision(6));
  const volumes = objects.map(object => object.values.volume);
  const volume = volumes.includes(null) ? null : Number(volumes.reduce((sum, value) => sum + value, 0).toPrecision(6));
  return { ...totals, size: sizeOfUnion(objects), volume };
}

function totalProblems(objects) {
  const byKind = new Map();
  for (const object of objects) {
    for (const problem of object.problems) {
      const known = byKind.get(problem.kind);
      byKind.set(problem.kind, known ? { ...known, count: known.count + problem.count } : { ...problem });
    }
  }
  return [...byKind.values()];
}

export async function inspectFile(options) {
  if (options.input === null) throw new InspectError('Pass the file to inspect, such as crucible inspect part.obj.');
  const inputPath = resolve(options.input);
  const name = basename(inputPath);
  const extension = checkExtension(inputPath);
  const bytes = await readInput(inputPath);
  if (SCENE_EXTENSIONS.includes(extension)) {
    return inspectSceneJson(name, bytes, options);
  }
  const parts = await readParts(extension, bytes, name);
  const { meshFromGeometry, lintMeshWithValues } = await loadLibraryModule('mesh.js');
  const objects = parts.map((part, index) => {
    const { positions, indices } = mergeParts([part]);
    return inspectObject({ name: part.name || `object ${index + 1}`, mesh: meshFromGeometry({ positions, indices }), lintMeshWithValues });
  });
  const problems = totalProblems(objects);
  const errors = problems.filter(problem => problem.severity === 'error').length;
  const warnings = problems.length - errors;
  const cleaned = objects.map(({ bounds, ...object }) => object);
  return { file: name, ok: errors === 0, errors, warnings, values: totalValues(objects), problems, objects: cleaned };
}

const VALUE_ROWS = Object.freeze([
  ['vertices', 'vertices'], ['edges', 'edges'], ['faces', 'faces'], ['triangles', 'triangles'], ['quads', 'quads'], ['ngons', 'n-gons'],
  ['parts', 'loose parts'], ['looseVertices', 'loose vertices'], ['boundaryEdges', 'boundary edges'], ['nonManifoldEdges', 'non-manifold edges'],
  ['nonManifoldVertices', 'non-manifold vertices'], ['degenerateFaces', 'degenerate faces'], ['duplicateVertices', 'duplicate vertices'],
  ['inconsistentEdges', 'inconsistent edges'],['invertedParts', 'inverted parts'],
]);

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function verdictOf({ errors, warnings }) {
  return errors === 0 && warnings === 0 ? 'sound' : `${plural(errors, 'problem')}, ${plural(warnings, 'warning')}`;
}

function valueLines(values) {
  const rows = VALUE_ROWS.map(([key, label]) => [label, String(values[key])]);
  rows.push(['size (x y z)', values.size.join(' x ')]);
  rows.push(['surface area', String(values.surfaceArea)]);
  rows.push(['volume', values.volume === null ? 'none, the surface is not closed' : String(values.volume)]);
  const width = Math.max(...rows.map(([label]) => label.length));
  const isText = value => value.startsWith('none');
  const numberWidth = Math.max(...rows.map(([, value]) => (isText(value) ? 0 : value.length)));
  return rows.map(([label, value]) => `  ${label.padEnd(width)}  ${isText(value) ? value : value.padStart(numberWidth)}`);
}

function problemLines(problems, maxProblems) {
  const ordered = [...problems].sort((first, second) => (first.severity === second.severity ? 0 : first.severity === 'error' ? -1 : 1));
  const lines = ordered.slice(0, maxProblems).map(problem => `  ${problem.severity.padEnd(7)}  ${problem.count} ${problem.kind}: ${problem.fix}`);
  if (ordered.length > maxProblems) lines.push(`  and ${ordered.length - maxProblems} more; raise --max-problems to list them.`);
  return lines;
}

export function describeInspection(result, { maxProblems = DEFAULT_MAX_PROBLEMS } = {}) {
  if (result.format === 'crucible.scene') {
    const summary = result.counts
      ? `${result.file}, ${plural(result.counts.nodes, 'node')}, ${plural(result.counts.parts, 'part')}`
      : result.file;
    const lines = [verdictOf(result), summary];
    if (result.problems.length > 0) {
      lines.push('', 'Problems', ...problemLines(result.problems, maxProblems));
    }
    return lines.join('\n');
  }
  const lines = [verdictOf(result), `${result.file}, ${plural(result.objects.length, 'object')}`, '', 'Values', ...valueLines(result.values)];
  if (result.problems.length > 0) lines.push('', 'Problems', ...problemLines(result.problems, maxProblems));
  if (result.objects.length > 1) {
    for (const object of result.objects) {
      lines.push('', `${object.name}: ${verdictOf(object)}`);
      if (object.problems.length > 0) lines.push(...problemLines(object.problems, maxProblems));
    }
  }
  return lines.join('\n');
}

export function exitCodeFor(result, { strict = false } = {}) {
  return result.errors > 0 || (strict && result.warnings > 0) ? 1 : 0;
}

export async function runInspectCommand(argumentList, { log = console.log, error = console.error } = {}) {
  try {
    const options = parseInspectArguments(argumentList);
    if (options.help) {
      log(INSPECT_USAGE);
      return 0;
    }
    const result = await inspectFile(options);
    log(options.json ? JSON.stringify(result) : describeInspection(result, { maxProblems: options.maxProblems }));
    return exitCodeFor(result, { strict: Boolean(options.strict) });
  } catch (failure) {
    error(`crucible inspect: ${failure.message}`);
    if (failure instanceof InspectError && /^(--|-[a-z]|Pass the file)/.test(failure.message)) error(INSPECT_USAGE);
    return 2;
  }
}
