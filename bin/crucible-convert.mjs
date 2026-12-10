// `crucible convert`: turns one OBJ, STL or PLY file into an OBJ, STL, PLY, 3MF or GLB file in the unit and up axis you choose (docs/cli-agent.md).
// Pure Node: it reads and writes with the library's own mesh readers and writers, so it needs no browser and no other package.
import { existsSync } from 'node:fs';
import { open, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNITS = Object.freeze(['m', 'cm', 'mm', 'in', 'ft']);
const UP_AXES = Object.freeze(['y', 'z']);
const INPUT_FORMATS = Object.freeze(['obj', 'stl', 'ply']);
const OUTPUT_FORMATS = Object.freeze(['obj', 'stl', 'ply', '3mf', 'glb']);
const UNIT_METERS = Object.freeze({ m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 });
// Reading a file into memory stops here; the readers then apply their own vertex and triangle limits.
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
const VALUE_FLAGS = Object.freeze(['--to', '--out', '--unit', '--from-unit', '--up', '--from-up']);
const SWITCH_FLAGS = Object.freeze(['--force', '--json', '--help', '-h']);
const GLB_INPUT_MESSAGE = 'GLB input is not supported yet; pass an OBJ, STL or PLY file.';
const THREE_MF_INPUT_MESSAGE = '3MF input is not supported; crucible convert only writes 3MF. Pass an OBJ, STL or PLY file.';

export const CONVERT_USAGE = `Usage: crucible convert <input> --to obj|stl|ply|3mf|glb [--out <file>] [--unit m|cm|mm|in|ft] [--from-unit <unit>] [--up y|z] [--from-up y|z] [--force] [--json]
Reads an OBJ, STL or PLY file and writes the same mesh as OBJ, STL, PLY, 3MF or GLB.
  --to          output format; when you leave it out, the extension of --out decides
  --out         output file; the default is the input name with the new extension, next to the input
  --unit        length unit of the output file (default m); GLB is always metres, 3MF always millimetres
  --up          up axis of the output file (default y); GLB is always Y up, 3MF always Z up
  --from-unit   length unit of the input file (default m); STL files are often millimetres, so pass --from-unit mm for those
  --from-up     up axis of the input file (default y)
  --force       replace the output file when it exists
  --json        print one JSON object instead of the sentence
Examples:
  crucible convert part.stl --to obj --from-unit mm
  crucible convert chair.obj --to stl --unit mm --up z --out print/chair.stl`;

class ConvertError extends Error {}

export function parseConvertArguments(argumentList) {
  const options = { input: null };
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (SWITCH_FLAGS.includes(argument)) {
      options[argument === '-h' ? 'help' : argument.slice(2)] = true;
    } else if (VALUE_FLAGS.includes(argument)) {
      const value = argumentList[index + 1];
      if (value === undefined || value.startsWith('--')) throw new ConvertError(`${argument}: pass a value, such as ${argument} ${exampleValue(argument)}.`);
      options[flagKey(argument)] = value;
      index += 1;
    } else if (argument.startsWith('-')) {
      throw new ConvertError(`${argument}: unknown option; crucible convert takes ${[...VALUE_FLAGS, ...SWITCH_FLAGS].join(', ')}.`);
    } else if (options.input === null) {
      options.input = argument;
    } else {
      throw new ConvertError(`${argument}: convert one file at a time; pass the others in separate runs.`);
    }
  }
  return options;
}

function flagKey(flag) {
  return flag.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function exampleValue(flag) {
  return { '--to': 'stl', '--out': '<file>', '--unit': 'mm', '--from-unit': 'mm', '--up': 'z', '--from-up': 'z' }[flag];
}

function checkChoice(flag, value, allowed) {
  if (!allowed.includes(value)) throw new ConvertError(`${flag} is ${value}; use ${allowed.join(', ')}.`);
  return value;
}

function extensionOf(path) {
  return extname(path).slice(1).toLowerCase();
}

function outputFormatFor(options, outputPath) {
  const requested = options.to ?? (outputPath ? extensionOf(outputPath) : undefined);
  if (requested === undefined) throw new ConvertError('--to: pass the output format, such as --to stl, or give --out a name with an extension.');
  const format = requested.toLowerCase();
  if (!OUTPUT_FORMATS.includes(format)) {
    const flag = options.to === undefined ? '--out' : '--to';
    throw new ConvertError(`${flag}: "${requested}" is not an output format; use ${OUTPUT_FORMATS.join(', ')}.`);
  }
  return format;
}

function checkExtensionMatches(options, format) {
  const extension = options.out ? extensionOf(options.out) : '';
  if (options.to === undefined || !OUTPUT_FORMATS.includes(extension) || extension === format) return;
  throw new ConvertError(`--to ${format} and --out ${options.out} disagree: the file would hold ${format.toUpperCase()} data under a .${extension} name. Change --to to ${extension}, or give --out a .${format} name.`);
}

// A 3MF file always holds millimetres with Z up, so a unit or up axis passed with it is a mistake the caller should hear about.
function checkFixedUnitAndUp(options, format) {
  if (format !== '3mf') return;
  for (const flag of ['unit', 'up']) {
    if (options[flag] !== undefined) throw new ConvertError(`--${flag} does not apply to 3mf: the file is always in millimetres with Z up. Omit --${flag}, or write obj, stl or ply to choose it.`);
  }
}

function inputFormatFor(inputPath, bytes) {
  const extension = extensionOf(inputPath);
  if (extension === 'glb' || extension === 'gltf' || bytes.subarray(0, 4).toString('latin1') === 'glTF') throw new ConvertError(GLB_INPUT_MESSAGE);
  if (!INPUT_FORMATS.includes(extension)) {
    throw new ConvertError(`${basename(inputPath)}: "${extension ? `.${extension}` : 'no extension'}" is not an input format; pass an OBJ, STL or PLY file, or rename the file to match its content.`);
  }
  if (extension !== 'ply' && bytes.subarray(0, 3).toString('latin1') === 'ply') {
    throw new ConvertError(`${basename(inputPath)}: the content is a PLY file; rename it to end in .ply.`);
  }
  if (extension === 'ply' && bytes.subarray(0, 3).toString('latin1') !== 'ply') {
    throw new ConvertError(`${basename(inputPath)}: a PLY file starts with the line "ply"; this one does not. Check the file or its extension.`);
  }
  return extension;
}

// A published package carries build/*.js; a source checkout runs src/*.js directly.
async function loadLibraryModule(builtName, sourceName) {
  const built = join(packageRoot, 'build', builtName);
  return import(pathToFileURL(existsSync(built) ? built : join(packageRoot, 'src', sourceName)).href);
}

async function writerFor(format) {
  if (format === 'glb') return { write: (await loadLibraryModule('crucible.module.js', 'export.js')).exportGlb };
  if (format === '3mf') return { write: (await loadLibraryModule('export-3mf.js', 'export-3mf.js')).export3mf };
  const { exportObj, exportPly, exportStl } = await loadLibraryModule('export-mesh.js', 'export-mesh.js');
  return { write: { obj: exportObj, stl: exportStl, ply: exportPly }[format] };
}

async function readParts(format, bytes, options, name) {
  const { parseObj, parsePly, parseStl } = await loadLibraryModule('import-mesh.js', 'import-mesh.js');
  const parse = { obj: parseObj, stl: parseStl, ply: parsePly }[format];
  return parse(bytes, { unit: options.fromUnit ?? 'm', up: options.fromUp ?? 'y', name });
}

function meshStatistics(parts, unit, up) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const { geometry, matrix } of parts) {
    triangles += geometry.indices.length / 3;
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      const point = transformedPoint(geometry.positions, offset, matrix);
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis], point[axis]);
        high[axis] = Math.max(high[axis], point[axis]);
      }
    }
  }
  const extents = high.map((value, axis) => value - low[axis]);
  // Z up swaps the depth and height extents; the file is the same mesh turned a quarter turn.
  const ordered = up === 'z' ? [extents[0], extents[2], extents[1]] : extents;
  const scale = UNIT_METERS[unit];
  return { triangles, size: ordered.map(value => Number((value / scale).toPrecision(6))) };
}

function transformedPoint(positions, offset, matrix) {
  const [x, y, z] = [positions[offset], positions[offset + 1], positions[offset + 2]];
  if (!matrix) return [x, y, z];
  return [0, 1, 2].map(row => matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row]);
}

async function readInput(inputPath) {
  let handle;
  try {
    handle = await open(inputPath, 'r');
  } catch {
    throw new ConvertError(`${inputPath}: no such file; pass the path of an OBJ, STL or PLY file.`);
  }
  // The size check and the read use one open handle, so the file cannot be swapped between them.
  try {
    const details = await handle.stat();
    if (!details.isFile()) throw new ConvertError(`${inputPath}: this is not a file; pass the path of an OBJ, STL or PLY file.`);
    if (details.size > MAX_INPUT_BYTES) throw new ConvertError(`${inputPath}: the file is ${details.size} bytes, above the ${MAX_INPUT_BYTES} byte limit; split or simplify the mesh first.`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function materialFileName(outputPath) {
  const candidate = `${basename(outputPath, extname(outputPath))}.mtl`;
  return /^[A-Za-z0-9_.-]{1,64}\.mtl$/.test(candidate) ? candidate : 'model.mtl';
}

function outputFilesFor({ format, parts, writer, outputPath, unit, up }) {
  if (format === 'obj') {
    const mtlFilename = materialFileName(outputPath);
    const written = writer.write(parts, { unit, up, mtlFilename });
    return [{ path: outputPath, data: written.obj }, { path: join(dirname(outputPath), mtlFilename), data: written.mtl }];
  }
  const data = ['glb', '3mf'].includes(format) ? writer.write(parts) : writer.write(parts, { unit, up });
  return [{ path: outputPath, data: Buffer.from(data) }];
}

// The folder of a new file may sit behind a link (the macOS temp folder does), so paths are compared by where they really are.
async function realPathOf(path) {
  try {
    return await realpath(path);
  } catch {
    return join(await realpath(dirname(path)).catch(() => dirname(path)), basename(path));
  }
}

// Every target is checked before the first write, so a refusal never leaves a half-written result.
async function checkTargets(files, inputPath, force) {
  const inputReal = await realPathOf(inputPath);
  // A hard link has another path but the same file behind it, so an existing target is also compared by identity.
  const inputDetails = await stat(inputPath);
  const targetsSeen = new Set();
  for (const file of files) {
    const targetReal = await realPathOf(file.path);
    if (targetsSeen.has(targetReal)) {
      throw new ConvertError(`--out: ${file.path} would hold both the mesh and its material file; pass an --out that ends in .obj.`);
    }
    targetsSeen.add(targetReal);
    const targetDetails = await stat(file.path).catch(() => null);
    const sameFile = targetDetails !== null && targetDetails.dev === inputDetails.dev && targetDetails.ino === inputDetails.ino;
    if (targetReal === inputReal || sameFile) {
      throw new ConvertError(`--out: ${file.path} is the input file, and --force would overwrite it; pass another --out.`);
    }
  }
  for (const file of files) {
    if (!force && existsSync(file.path)) throw new ConvertError(`${file.path}: the file exists; pass --force to replace it, or --out <file> to write somewhere else.`);
  }
}

async function writeOutputs(files, force) {
  for (const file of files) {
    try {
      await writeFile(file.path, file.data, { flag: force ? 'w' : 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') throw new ConvertError(`${file.path}: the file exists; pass --force to replace it, or --out <file> to write somewhere else.`);
      if (error.code === 'ENOENT') throw new ConvertError(`${file.path}: the folder does not exist; create it, or pass --out <file> in an existing folder.`);
      throw error;
    }
  }
  return files.map(file => file.path);
}

function describe(result) {
  const [width, depth, height] = result.size;
  const unitNote = result.unit;
  const extra = result.files.length > 1 ? ` (with ${result.files.slice(1).join(', ')})` : '';
  return `Wrote ${result.out}${extra}: ${result.triangles} triangles, ${width} x ${depth} x ${height} ${unitNote} (x, y, z).`;
}

export async function convertFile(options) {
  if (options.input === null) throw new ConvertError('Pass the file to convert, such as crucible convert part.stl --to obj.');
  const inputPath = resolve(options.input);
  const unit = checkChoice('--unit', options.unit ?? 'm', UNITS);
  const up = checkChoice('--up', options.up ?? 'y', UP_AXES);
  checkChoice('--from-unit', options.fromUnit ?? 'm', UNITS);
  checkChoice('--from-up', options.fromUp ?? 'y', UP_AXES);
  const format = outputFormatFor(options, options.out);
  checkExtensionMatches(options, format);
  checkFixedUnitAndUp(options, format);
  const outputPath = resolve(options.out ?? join(dirname(inputPath), `${basename(inputPath, extname(inputPath))}.${format}`));
  if (extensionOf(inputPath) === '3mf') throw new ConvertError(THREE_MF_INPUT_MESSAGE);
  const bytes = await readInput(inputPath);
  const inputFormat = inputFormatFor(inputPath, bytes);
  const parts = await readParts(inputFormat, bytes, options, basename(inputPath, extname(inputPath)));
  const writer = await writerFor(format);
  const outputUnit = { glb: 'm', '3mf': 'mm' }[format] ?? unit;
  const outputUp = { glb: 'y', '3mf': 'z' }[format] ?? up;
  const force = options.force === true;
  const outputFiles = outputFilesFor({ format, parts, writer, outputPath, unit, up });
  await checkTargets(outputFiles, inputPath, force);
  const files = await writeOutputs(outputFiles, force);
  const { triangles, size } = meshStatistics(parts, outputUnit, outputUp);
  return { out: outputPath, files, format, triangles, size, unit: outputUnit, up: outputUp };
}

export async function runConvertCommand(argumentList, { log = console.log, error = console.error } = {}) {
  try {
    const options = parseConvertArguments(argumentList);
    if (options.help) {
      log(CONVERT_USAGE);
      return 0;
    }
    const result = await convertFile(options);
    log(options.json ? JSON.stringify(result) : describe(result));
    return 0;
  } catch (failure) {
    error(`crucible convert: ${failure.message}`);
    if (failure instanceof ConvertError && /^(--|Pass the file)/.test(failure.message)) error(CONVERT_USAGE);
    return 1;
  }
}
