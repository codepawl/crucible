// Writes the sun and the area lights into a GLB as KHR_lights_punctual lights. A separate step on the finished file, so the core
// bundle does not carry it: only the GLB export tool loads this module.
import { quat } from 'gl-matrix';
import { areaLightEntries } from './export-area-lights.js';

const LIGHT_EXTENSION = 'KHR_lights_punctual';
const GLB_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;

function finiteList(values, length, label) {
  if ((!Array.isArray(values) && !ArrayBuffer.isView(values)) || values.length !== length || !Array.from(values).every(Number.isFinite)) {
    throw new RangeError(`GLB export ${label} must be ${length} finite numbers, got ${JSON.stringify(values && Array.from(values))}.`);
  }
  return Array.from(values);
}

/** The light and its node rotation: the node looks along -Z away from the sun, and the brightest channel of color times intensity is the glTF intensity. */
function sunLight(sun) {
  const towardSun = finiteList(sun.direction, 3, 'sun direction');
  const length = Math.hypot(...towardSun);
  if (!(length > 0)) throw new RangeError('GLB export sun direction cannot be a zero vector. Give it a direction such as [0, 1, 0].');
  const strength = finiteList(sun.color ?? [1, 1, 1], 3, 'sun color').map(value => value * (sun.intensity ?? 1));
  if (strength.some(value => value < 0)) throw new RangeError('GLB export sun color times intensity cannot be negative. Pass keyColor and keyIntensity of 0 or more.');
  const intensity = Math.max(...strength);
  const definition = { name: 'sun', type: 'directional', color: intensity > 0 ? strength.map(value => value / intensity) : [1, 1, 1], intensity };
  if (sun.angularRadius !== undefined) definition.extras = { sunAngularRadius: sun.angularRadius };
  const rotation = Array.from(quat.rotationTo(quat.create(), [0, 0, 1], towardSun.map(value => value / length)));
  return { definition, rotation };
}

function sunEntry(sun) {
  const { definition, rotation } = sunLight(sun);
  return { definition, node: { name: 'sun', rotation } };
}

/**
 * Returns the GLB with each entry added as a light on its own root node. An entry is `{ definition, node }`: the
 * KHR_lights_punctual light and its node without the light reference.
 */
function appendLightsToGlb(binary, entries) {
  const view = new DataView(binary);
  const jsonLength = view.getUint32(GLB_HEADER_BYTES, true);
  const jsonStart = GLB_HEADER_BYTES + CHUNK_HEADER_BYTES;
  const document = JSON.parse(new TextDecoder().decode(new Uint8Array(binary, jsonStart, jsonLength)));
  const lights = document.extensions?.[LIGHT_EXTENSION]?.lights ?? [];
  for (const { definition, node } of entries) {
    lights.push(definition);
    document.nodes.push({ ...node, extensions: { [LIGHT_EXTENSION]: { light: lights.length - 1 } } });
    document.scenes[0].nodes.push(document.nodes.length - 1);
  }
  document.extensions = { ...document.extensions, [LIGHT_EXTENSION]: { lights } };
  if (!document.extensionsUsed?.includes(LIGHT_EXTENSION)) document.extensionsUsed = [...(document.extensionsUsed ?? []), LIGHT_EXTENSION];
  const text = new TextEncoder().encode(JSON.stringify(document));
  const paddedLength = Math.ceil(text.length / 4) * 4;
  const rest = new Uint8Array(binary, jsonStart + jsonLength);
  const output = new Uint8Array(jsonStart + paddedLength + rest.length);
  output.set(new Uint8Array(binary, 0, jsonStart));
  output.fill(0x20, jsonStart, jsonStart + paddedLength);
  output.set(text, jsonStart);
  output.set(rest, jsonStart + paddedLength);
  const outputView = new DataView(output.buffer);
  outputView.setUint32(8, output.length, true);
  outputView.setUint32(GLB_HEADER_BYTES, paddedLength, true);
  return output.buffer;
}

/**
 * Returns the GLB with the sun added as a directional light on its own root node.
 * `sun` is `{ direction, color, intensity, angularRadius }`: the environment's lightDirection (toward the sun), keyColor, keyIntensity
 * and the optional sun half-angle. Reading the file back gives the same keyColor, because color times intensity is kept.
 * @param {ArrayBuffer} binary a GLB from exportGlb
 * @returns {ArrayBuffer}
 */
export function addSunToGlb(binary, sun) {
  return appendLightsToGlb(binary, [sunEntry(sun)]);
}

/**
 * Returns the GLB with the sun (when `sun` is given) and each emitting area light (as a spot, see export-area-lights.js) added as lights.
 * The sun goes first. A scene with neither gives the file back unchanged.
 * @param {ArrayBuffer} binary a GLB from exportGlb
 * @param {{ sun?: object, areaLights?: object[] }} lights
 * @returns {ArrayBuffer}
 */
export function addSceneLightsToGlb(binary, { sun, areaLights = [] }) {
  const entries = [...(sun ? [sunEntry(sun)] : []), ...areaLightEntries(areaLights)];
  return entries.length ? appendLightsToGlb(binary, entries) : binary;
}
