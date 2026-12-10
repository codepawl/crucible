// `crucible check-print`: tells you whether an OBJ, STL or PLY file is ready for a 3D printer (docs/cli-agent.md).
// Pure Node: it reads the file with the library's mesh readers and judges it with `checkPrintability`, so it needs no browser.
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNITS = Object.freeze(['mm', 'cm', 'm', 'in', 'ft']);
const UP_AXES = Object.freeze(['y', 'z']);
const INPUT_FORMATS = Object.freeze(['obj', 'stl', 'ply']);
const MILLIMETRES_PER_UNIT = Object.freeze({ mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 });
const METRES_PER_UNIT = Object.freeze({ mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 });
// The same limit `crucible convert` uses; the readers then apply their own vertex and triangle limits.
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
const DEFAULT_MIN_WALL_MILLIMETRES = 0.8;
const DEFAULT_MAX_OVERHANG_DEGREES = 45;
const VALUE_FLAGS = Object.freeze(['--unit', '--up', '--min-wall', '--max-overhang', '--bed']);
const SWITCH_FLAGS = Object.freeze(['--json', '--help', '-h']);
const EXAMPLE_VALUES = Object.freeze({ '--unit': 'mm', '--up': 'z', '--min-wall': '1.2', '--max-overhang': '50', '--bed': '220x220x250' });

export const CHECK_PRINT_USAGE = `Usage: crucible check-print <file> [--unit mm|cm|m|in|ft] [--up y|z] [--min-wall <length>] [--max-overhang <deg>] [--bed <x>x<y>x<z>] [--json]
Tells you whether an OBJ, STL or PLY file is ready to print: closed surface, wall thickness, overhang, size and volume.
  --unit          length unit of the file and of every length you pass (default mm; STL and OBJ files carry no unit)
  --up            up axis of the file (default y); pass z for files from CAD and most slicers
  --min-wall      thinnest wall that still prints, in the file unit (default 0.8 mm)
  --max-overhang  steepest overhang in degrees from vertical (default 45)
  --bed           printer bed as width x depth x height in the file unit, such as 220x220x250
  --json          print the full result as one JSON object
Exit code: 0 when the file is ready, 1 when a check fails, 2 when the command or the file cannot be used.
Examples:
  crucible check-print part.stl
  crucible check-print bracket.stl --unit in --bed 8x8x10 --json`;

class CheckPrintError extends Error {}

export function parseCheckPrintArguments(argumentList) {
  const options = { input: null };
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (SWITCH_FLAGS.includes(argument)) {
      options[argument === '-h' ? 'help' : argument.slice(2)] = true;
    } else if (VALUE_FLAGS.includes(argument)) {
      const value = argumentList[index + 1];
      if (value === undefined || value.startsWith('--')) throw new CheckPrintError(`${argument}: pass a value, such as ${argument} ${EXAMPLE_VALUES[argument]}.`);
      options[flagKey(argument)] = value;
      index += 1;
    } else if (argument.startsWith('-')) {
      throw new CheckPrintError(`${argument}: unknown option; crucible check-print takes ${[...VALUE_FLAGS, ...SWITCH_FLAGS].join(', ')}.`);
    } else if (options.input === null) {
      options.input = argument;
    } else {
      throw new CheckPrintError(`${argument}: check one file at a time; pass the others in separate runs.`);
    }
  }
  return options;
}

function flagKey(flag) {
  return flag.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function checkChoice(flag, value, allowed) {
  if (!allowed.includes(value)) throw new CheckPrintError(`${flag} is ${value}; use ${allowed.join(', ')}.`);
  return value;
}

const PLAIN_DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function parseNumber(flag, text, minimum, maximum, description) {
  const value = PLAIN_DECIMAL.test(text.trim()) ? Number(text) : Number.NaN;
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new CheckPrintError(`${flag} is ${text}; pass ${description}, such as ${flag} ${EXAMPLE_VALUES[flag]}.`);
  }
  return value;
}

function parseBed(text, millimetresPerUnit) {
  const sizes = text.split(/x/i).map(part => (PLAIN_DECIMAL.test(part.trim()) ? Number(part) : Number.NaN));
  const valid = sizes.length === 3 && sizes.every(size => Number.isFinite(size) && size > 0);
  if (!valid) throw new CheckPrintError(`--bed is ${text}; pass three sizes joined by x, such as --bed 220x220x250.`);
  return sizes.map(size => size * millimetresPerUnit);
}

function extensionOf(path) {
  return extname(path).slice(1).toLowerCase();
}

function inputFormatFor(inputPath, bytes) {
  const extension = extensionOf(inputPath);
  if (extension === 'glb' || extension === 'gltf' || bytes.subarray(0, 4).toString('latin1') === 'glTF') {
    throw new CheckPrintError(`${basename(inputPath)}: GLB input is not supported yet; export the model as OBJ, STL or PLY, or run crucible convert on it first.`);
  }
  if (!INPUT_FORMATS.includes(extension)) {
    throw new CheckPrintError(`${basename(inputPath)}: "${extension ? `.${extension}` : 'no extension'}" is not an input format; pass an OBJ, STL or PLY file, or rename the file to match its content.`);
  }
  const startsLikePly = bytes.subarray(0, 3).toString('latin1') === 'ply';
  if (extension !== 'ply' && startsLikePly) throw new CheckPrintError(`${basename(inputPath)}: the content is a PLY file; rename it to end in .ply.`);
  if (extension === 'ply' && !startsLikePly) throw new CheckPrintError(`${basename(inputPath)}: a PLY file starts with the line "ply"; this one does not. Check the file or its extension.`);
  return extension;
}

async function readInput(inputPath) {
  let handle;
  try {
    handle = await open(inputPath, 'r');
  } catch {
    throw new CheckPrintError(`${inputPath}: no such file; pass the path of an OBJ, STL or PLY file.`);
  }
  // The size check and the read use one open handle, so the file cannot be swapped between them.
  try {
    const details = await handle.stat();
    if (!details.isFile()) throw new CheckPrintError(`${inputPath}: this is not a file; pass the path of an OBJ, STL or PLY file.`);
    if (details.size > MAX_INPUT_BYTES) throw new CheckPrintError(`${inputPath}: the file is ${details.size} bytes, above the ${MAX_INPUT_BYTES} byte limit; split or simplify the mesh first.`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

// A published package carries build/*.js; a source checkout runs src/*.js directly.
async function loadLibraryModule(builtName, sourceName) {
  const built = join(packageRoot, 'build', builtName);
  return import(pathToFileURL(existsSync(built) ? built : join(packageRoot, 'src', sourceName)).href);
}

async function readParts(format, bytes, { unit, up }, name) {
  const { parseObj, parsePly, parseStl } = await loadLibraryModule('import-mesh.js', 'import-mesh.js');
  const parse = { obj: parseObj, stl: parseStl, ply: parsePly }[format];
  try {
    return parse(bytes, { unit, up, name });
  } catch (failure) {
    throw new CheckPrintError(`${name}.${format}: ${failure.message}`);
  }
}

function transformedPoint(positions, offset, matrix) {
  const [x, y, z] = [positions[offset], positions[offset + 1], positions[offset + 2]];
  if (!matrix) return [x, y, z];
  return [0, 1, 2].map(row => matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row]);
}

// Every part is moved into world space, so the check sees one object.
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

const MINIMUM_WALL_RANGE_MILLIMETRES = [0.01, 1000];

function printOptionsFor(options, unit) {
  const millimetresPerUnit = MILLIMETRES_PER_UNIT[unit];
  const printOptions = { up: 'y' };
  if (options.minWall !== undefined) {
    const smallest = MINIMUM_WALL_RANGE_MILLIMETRES[0] / millimetresPerUnit;
    const largest = MINIMUM_WALL_RANGE_MILLIMETRES[1] / millimetresPerUnit;
    const description = `a wall thickness from ${Number(smallest.toPrecision(3))} to ${Number(largest.toPrecision(3))} ${unit}`;
    printOptions.minWall = parseNumber('--min-wall', options.minWall, smallest, largest, description) * millimetresPerUnit;
  }
  if (options.maxOverhang !== undefined) printOptions.maxOverhang = parseNumber('--max-overhang', options.maxOverhang, 0, 90, 'an angle from 0 to 90 degrees');
  if (options.bed !== undefined) printOptions.bed = parseBed(options.bed, millimetresPerUnit);
  return printOptions;
}

export async function checkPrintFile(options) {
  if (options.input === null) throw new CheckPrintError('Pass the file to check, such as crucible check-print part.stl.');
  const inputPath = resolve(options.input);
  const unit = checkChoice('--unit', options.unit ?? 'mm', UNITS);
  const up = checkChoice('--up', options.up ?? 'y', UP_AXES);
  const printOptions = printOptionsFor(options, unit);
  const bytes = await readInput(inputPath);
  const format = inputFormatFor(inputPath, bytes);
  const parts = await readParts(format, bytes, { unit, up }, basename(inputPath, extname(inputPath)));
  const { checkPrintability } = await loadLibraryModule('mesh-print-check.js', 'mesh-print-check.js');
  let result;
  try {
    result = checkPrintability(mergeParts(parts), printOptions);
  } catch (failure) {
    throw new CheckPrintError(`${basename(inputPath)}: ${failure.message}`);
  }
  // The library `up` is the axis after the reader turned the file Y up, so the file's own axis is named `fileUp`.
  return { ...result, file: basename(inputPath), unit, fileUp: up, parts: parts.length };
}

function number(value) {
  return String(Number(value.toPrecision(4)));
}

function colourFor(stream, environment) {
  const useColour = Boolean(stream.isTTY) && !('NO_COLOR' in environment) && environment.TERM !== 'dumb';
  return (code, text) => (useColour ? `\u001b[${code}m${text}\u001b[0m` : text);
}

function checkLines(result, unit) {
  const perUnit = MILLIMETRES_PER_UNIT[unit];
  const inUnit = millimetres => number(millimetres / perUnit);
  const failed = name => result.fails.includes(name);
  const lines = [];
  lines.push({ failed: failed('closed'), text: result.closed
    ? 'Closed surface: yes.'
    : 'Closed surface: no, the surface has holes or loose edges. Fill the holes in your modelling program so the slicer can tell inside from outside.' });
  const { minimum, limit, faces } = result.thinWalls;
  const wallMeasured = minimum === null || minimum === undefined ? 'no wall measured' : `thinnest wall ${inUnit(minimum)} ${unit}`;
  lines.push({ failed: failed('thinWalls'), text: failed('thinWalls')
    ? `Wall thickness: ${wallMeasured}, ${faces} faces thinner than ${inUnit(limit)} ${unit}. Thicken those walls to at least ${inUnit(limit)} ${unit}, or lower --min-wall if your printer can do it.`
    : `Wall thickness: ${wallMeasured}, at least ${inUnit(limit)} ${unit} everywhere it was measured.` });
  const share = number(result.overhang.share * 100);
  lines.push({ failed: failed('overhang'), text: failed('overhang')
    ? `Overhang: ${share}% of the surface leans past ${result.overhang.maxAngle} degrees. Turn the part, add supports in your slicer, or raise --max-overhang.`
    : `Overhang: ${share}% of the surface leans past ${result.overhang.maxAngle} degrees.` });
  // The library lists size as x, up, depth; people read width, depth, height.
  const [width, height, depth] = result.size.map(inUnit);
  const sizeText = `${width} x ${depth} x ${height} ${unit}`;
  if (result.fitsBed === undefined) lines.push({ failed: false, text: `Size: ${sizeText} (width x depth x height, no --bed given).` });
  else lines.push({ failed: failed('bed'), text: failed('bed')
    ? `Size: ${sizeText}, bigger than the bed. Scale the model down, turn it, or use a larger printer.`
    : `Size: ${sizeText}, fits the bed.` });
  if (result.closed) {
    lines.push({ failed: failed('volume'), text: failed('volume')
      ? 'Volume: none, the shell is closed but flat and has no inside. Give the model thickness.'
      : `Volume: ${number(result.volumeCm3)} cm3.` });
  }
  return lines;
}

export function describeCheck(result, { colour = (_code, text) => text } = {}) {
  const problems = result.fails.length;
  const verdict = result.ok ? colour('32', 'Ready to print') : colour('31', `Not ready: ${problems} ${problems === 1 ? 'problem' : 'problems'}`);
  const merged = result.parts > 1 ? ` Merged ${result.parts} parts into one object.` : '';
  const lines = [`${verdict}`, `${result.file}, read as ${result.unit}, ${result.fileUp} up.${merged}`];
  for (const line of checkLines(result, result.unit)) lines.push(`${line.failed ? colour('31', 'Fail') : colour('32', 'Pass')}  ${line.text}`);
  if (result.sampled) lines.push('Wall thickness was measured on a sample of the faces; a small thin spot can be missed.');
  return lines.join('\n');
}

export async function runCheckPrintCommand(argumentList, { log = console.log, error = console.error, stdout = process.stdout, environment = process.env } = {}) {
  try {
    const options = parseCheckPrintArguments(argumentList);
    if (options.help) {
      log(CHECK_PRINT_USAGE);
      return 0;
    }
    const result = await checkPrintFile(options);
    log(options.json ? JSON.stringify(result) : describeCheck(result, { colour: colourFor(stdout, environment) }));
    return result.ok ? 0 : 1;
  } catch (failure) {
    error(`crucible check-print: ${failure.message}`);
    if (failure instanceof CheckPrintError && /^(--|-[a-z]|Pass the file)/.test(failure.message)) error(CHECK_PRINT_USAGE);
    return 2;
  }
}
