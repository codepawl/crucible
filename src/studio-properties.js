import { DEFAULT_SCENE_OUTPUT, SCENE_OUTPUT_LIMITS, sceneOutputOf } from './scene-output.js';
import { cameraFieldOfView } from './camera.js';
import { DEFAULT_SUN_ANGULAR_RADIUS } from './environment-shading.js';
import { BUNDLED_ENVIRONMENT_NAMES } from './look-catalog.js';
import { DEFAULT_SPECULAR_ANTI_ALIASING, MAXIMUM_SPECULAR_ANTI_ALIASING } from './lighting.js';
import { IES_PROFILE_NAMES, resolveIesProfile } from './light-profile.js';
import { PHYSICAL_SKY_PRESETS, PHYSICAL_SKY_PRESET_NAMES } from './physical-sky.js';
import { CLOUD_TYPES } from './sky-clouds.js';
import { sunAnglesFromClock } from './sun-clock.js';
import { formatLengthInputValue, lengthFromUnit, lengthToUnit, parseLengthInput } from './studio-units.js';

// The properties of the camera, the sun and the lights that Studio lets a person edit, as one declarative table.
// Studio draws its property panels from these rows, so a later area (world, effects) adds rows and no panel code.
// Ranges and enums repeat the validators of agent-look.js, agent-scene.js and camera.js, which stay the authority.
//
// A row says:
//   id             the name of the field in the recipe (or of the group of fields it writes)
//   label          the short title the panel shows; the group it sits in supplies the rest ("Strength" under Sun)
//   name           the full name for a screen reader, when the label alone would repeat in another group ("Sun strength")
//   unit           the unit the control shows beside its number: °, m or mm
//   displayScale   what a recipe value is multiplied by to show it in its unit (180 / pi for a radian field)
//   displayStep    the step of a number control in the shown unit, when it is not step times displayScale
//   control        number, slider, colour, toggle, vector or sunpad
//   appliesTo      the object kinds that show the row (camera, sun, point, spot, area)
//   section        the group title the row sits under
//   read           (source, context) => the value the control shows; source is the camera, the environment or one light
//   write          (value, source, context) => the patch for that object; undefined values remove a field
//   motionProperty the name a motion track or driver uses for this field when it differs from id
//   visibleWhen    (source) => false hides the row while it has no meaning (a focal length of an orthographic camera)
//   enabledWhen    (source) => false dims the row and locks it while it stays on screen (the f-stop while depth of field is off)
//   offValue       the number a clearable row shows while it is cleared and has shown none yet
//   context        { aspect, lastValueOf(id) }: the shape of the viewport and the last number the panel showed for a row

const POSITION_LIMIT = 1e6;
const DEFAULT_SENSOR_WIDTH = 36;
const DEFAULT_LIGHT_COLOR = Object.freeze([1, 1, 1]);
const LIGHT_KINDS = Object.freeze(['point', 'spot', 'area']);
const LIGHT_KINDS_WITH_RADIUS = Object.freeze(['point', 'spot']);
const LIGHT_KINDS_WITH_DIRECTION = Object.freeze(['spot', 'area']);

export const PROPERTY_SECTIONS = Object.freeze({
  light: 'Light',
  shape: 'Shape',
  shadow: 'Shadows',
  transform: 'Transform',
  lens: 'Lens',
  depthOfField: 'Depth of field',
  sun: 'Sun',
  world: 'World',
  atmosphere: 'Fog',
  film: 'Film',
  effects: 'Effects',
  sceneShadow: 'Shadows',
  quality: 'Quality',
  output: 'Output',
});

export const PROPERTY_SUBGROUPS = Object.freeze({
  physicalSky: 'Physical sky',
  skyClouds: 'Sky clouds',
  wetness: 'Wetness and rain',
  volumeDetail: 'Volume detail',
  lightLinking: 'Light linking',
});

// The scene-level kinds read one record of the recipe: the environment (world, quality), the effects or the shadow.
export const PROPERTY_SCENE_KINDS = Object.freeze(['world', 'quality', 'effects', 'shadow', 'output']);
const DEFAULT_SUN_BOUNCE = 1;
// Recipe values stay as the recipe spells them; these are only the names a person reads.
const CHOICE_DISPLAY_LABELS = Object.freeze({ aces: 'ACES', agx: 'AgX', neutral: 'Neutral', standard: 'Standard' });

/** The name a choice shows: a known option's own spelling (aces is ACES), else the value with its first letter capitalised and dashes read as spaces. */
export function choiceDisplayLabel(value) {
  if (CHOICE_DISPLAY_LABELS[value]) {
    return CHOICE_DISPLAY_LABELS[value];
  }
  const spaced = String(value).replace(/[-_]+/gu, ' ');
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

const HDRI_CHOICES = Object.freeze([{ value: null, label: 'None' }, ...BUNDLED_ENVIRONMENT_NAMES.map(name => ({ value: name, label: choiceDisplayLabel(name) }))]);
const CUSTOM_IES_CHOICE = '__custom__';
const DEFAULT_CUSTOM_IES = Object.freeze({ angles: Object.freeze([0, 45, 90]), candela: Object.freeze([1, 0.5, 0]) });
const IES_CHOICES = Object.freeze([
  { value: null, label: 'None' },
  ...IES_PROFILE_NAMES.map(name => ({ value: name, label: choiceDisplayLabel(name) })),
  { value: CUSTOM_IES_CHOICE, label: 'Custom' },
]);
const PHYSICAL_SKY_PRESET_CHOICES = Object.freeze([
  { value: null, label: 'Custom' },
  ...PHYSICAL_SKY_PRESET_NAMES.map(name => ({ value: name, label: choiceDisplayLabel(name) })),
]);
const CLOUD_TYPE_CHOICES = Object.freeze(CLOUD_TYPES.map(name => ({ value: name, label: choiceDisplayLabel(name) })));
const PUDDLE_SOURCE_CHOICES = Object.freeze([
  { value: 'height', label: 'Height' },
  { value: 'cavity', label: 'Cavity' },
]);
const LIGHT_KINDS_WITH_IES = Object.freeze(['spot', 'area']);
const DEFAULT_F_STOP = 2.8;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const DEGREES_TO_RADIANS = Math.PI / 180;
const MAXIMUM_DISPLAYED_DECIMALS = 3;
const HDRI_ID_PREFIX_LENGTH = 8;

/** Splits a comma or whitespace separated node ID list; returns undefined when empty. */
export function parseNodeIdList(rawText) {
  if (rawText === null || rawText === undefined) {
    return undefined;
  }
  const ids = String(rawText).split(/[\s,]+/u).map(entry => entry.trim()).filter(Boolean);
  return ids.length > 0 ? [...new Set(ids)] : undefined;
}

/** Formats a node ID array as a comma-separated string for a text input. */
export function formatNodeIdList(nodeIds) {
  return Array.isArray(nodeIds) && nodeIds.length > 0 ? nodeIds.join(', ') : '';
}

/** Formats a custom IES profile ({ angles, candela }) as "angle:candela, ..." pairs. */
export function formatCustomIesProfile(profile) {
  if (!profile || typeof profile !== 'object' || !Array.isArray(profile.angles) || !Array.isArray(profile.candela)) {
    return '';
  }
  return profile.angles.map((angle, index) => `${formatPropertyNumber(angle)}:${formatPropertyNumber(profile.candela[index])}`).join(', ');
}

/** Parses "angle:candela, ..." text into a validated custom IES profile object. */
export function parseCustomIesProfile(rawText) {
  const entries = String(rawText ?? '').split(',').map(part => part.trim()).filter(Boolean);
  const angles = [];
  const candela = [];
  for (const entry of entries) {
    const [angleText, candelaText, ...extra] = entry.split(':').map(part => part.trim());
    if (extra.length > 0 || angleText === '' || candelaText === undefined || candelaText === '') {
      throw new RangeError('Custom IES entries must use angle:candela pairs separated by commas, such as "0:1, 45:0.5, 90:0".');
    }
    angles.push(Number(angleText));
    candela.push(Number(candelaText));
  }
  return resolveIesProfile({ angles, candela }, 'ies');
}

function physicalSkyOf(environment) {
  return environment.sky?.type === 'physical' ? environment.sky : null;
}

function isPhysicalSkyEnabled(environment) {
  return physicalSkyOf(environment) !== null;
}

function skyCloudsOf(environment) {
  return physicalSkyOf(environment)?.clouds ?? null;
}

function hasSkyClouds(environment) {
  return skyCloudsOf(environment) !== null;
}

function patchPhysicalSky(environment, patch) {
  const current = physicalSkyOf(environment) ?? { type: 'physical' };
  return { sky: { ...current, type: 'physical', ...patch } };
}

function patchSkyClouds(environment, patch) {
  const currentClouds = skyCloudsOf(environment) ?? { type: 'cumulus', coverage: 0.48 };
  return patchPhysicalSky(environment, { clouds: { ...currentClouds, ...patch } });
}

function activePhysicalSkyPreset(environment) {
  const sky = physicalSkyOf(environment);
  if (!sky) {
    return null;
  }
  for (const name of PHYSICAL_SKY_PRESET_NAMES) {
    const preset = PHYSICAL_SKY_PRESETS[name];
    if (Math.abs((sky.sunElevation ?? 45) - preset.sunElevation) < 1e-3 && Math.abs((sky.sunRotation ?? 0) - preset.sunRotation) < 1e-3) {
      return name;
    }
  }
  return null;
}

function inferSolarHour(environment) {
  const sky = physicalSkyOf(environment);
  if (!sky) {
    return null;
  }
  const elevationRadians = (sky.sunElevation ?? 45) * DEGREES_TO_RADIANS;
  const rotationRadians = (sky.sunRotation ?? 0) * DEGREES_TO_RADIANS;
  const hourAngleRadians = Math.atan2(-Math.cos(elevationRadians) * Math.sin(rotationRadians), Math.sin(elevationRadians));
  const hours = 12 + (hourAngleRadians * RADIANS_TO_DEGREES) / 15;
  return Math.round((((hours % 24) + 24) % 24) * 1000) / 1000;
}

/** A number as a person reads it: at most three decimals, trailing zeros trimmed, so 0.400 shows as 0.4 and 46.3241 as 46.324. */
export function formatPropertyNumber(value) {
  if (!Number.isFinite(value)) {
    return '';
  }
  const scale = 10 ** MAXIMUM_DISPLAYED_DECIMALS;
  const rounded = Math.round(value * scale) / scale;
  return rounded === 0 ? '0' : String(rounded);
}

/** The scale from the recipe's value to the shown one: 180 / pi for a field the recipe keeps in radians, else 1. */
function displayScaleOf(field) {
  return field.displayScale ?? 1;
}

/** The value a row shows for the recipe's value, in the unit the row names (degrees for a radian field, display length unit for metres). */
export function propertyDisplayValue(field, storedValue, lengthUnit = 'm') {
  return field.unit === 'm' ? lengthToUnit(storedValue, lengthUnit) : storedValue * displayScaleOf(field);
}

/** The recipe's value for what a person typed in the row's unit; the inverse of propertyDisplayValue. */
export function propertyStoredValue(field, displayedValue, lengthUnit = 'm') {
  return field.unit === 'm' ? lengthFromUnit(displayedValue, lengthUnit) : displayedValue / displayScaleOf(field);
}

/** The range and step a number control of this row takes, in the shown unit. */
export function propertyDisplayRange(field, lengthUnit = 'm') {
  if (field.unit === 'm') {
    return {
      min: lengthToUnit(field.min, lengthUnit),
      max: lengthToUnit(field.max, lengthUnit),
      step: lengthToUnit(field.step, lengthUnit),
    };
  }
  const scale = displayScaleOf(field);
  return { min: field.min * scale, max: field.max * scale, step: field.displayStep ?? field.step * scale };
}

/** The text a row shows for its value: the number in its unit's scale, three decimals at most (the unit is drawn apart). */
export function propertyValueText(field, storedValue, lengthUnit = 'm') {
  if (field.unit === 'm') {
    return formatLengthInputValue(storedValue, lengthUnit);
  }
  return formatPropertyNumber(propertyDisplayValue(field, storedValue));
}

/** Parses what a person typed into the recipe's stored value (accepting length unit suffixes when `field.unit === 'm'`). */
export function parsePropertyInput(field, rawText, lengthUnit = 'm') {
  if (field.unit === 'm') {
    return parseLengthInput(rawText, lengthUnit);
  }
  const text = String(rawText ?? '').trim();
  if (text === '') {
    return null;
  }
  const typed = Number(text);
  return Number.isFinite(typed) ? propertyStoredValue(field, typed) : null;
}

/** The unit symbol displayed next to a row's digits. */
export function propertyUnitMark(field, lengthUnit = 'm') {
  return field.unit === 'm' ? lengthUnit : (field.unit ?? '');
}

/** The name a screen reader and a test finds a row by; it keeps the group word the short visible label drops. */
export function propertyNameOf(field) {
  return field.name ?? field.label;
}

/** What the HDRI choice shows for an id: the catalog's name when `catalogNames` knows it, else "Custom" and the id's first characters. */
export function hdriChoiceLabel(id, catalogNames = {}) {
  return catalogNames[id] ?? `Custom ${id.slice(0, HDRI_ID_PREFIX_LENGTH)}`;
}

function isPerspective(camera) {
  return camera.projection !== 'orthographic';
}

function distanceBetween(from, to) {
  return Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
}

/** The focal length in millimetres of a camera, read from its focal length or worked out from its field of view. */
function focalLengthOf(camera, context) {
  if (camera.focalLength !== undefined) {
    return camera.focalLength;
  }
  const sensorWidth = camera.sensorWidth ?? DEFAULT_SENSOR_WIDTH;
  const verticalFieldOfView = cameraFieldOfView(camera, context.aspect);
  return sensorWidth / context.aspect / (2 * Math.tan((verticalFieldOfView * Math.PI) / 360));
}

/** The focal length in millimetres a camera shows, whether the recipe names it or names a field of view. */
export function cameraFocalLengthMillimetres(camera, context) {
  return focalLengthOf(camera, context);
}

function lightRow(id, label, control, section, appliesTo, extra = {}) {
  return { id, label, control, section, appliesTo, ...extra };
}

const LIGHT_ROWS = [
  lightRow('color', 'Color', 'colour', 'light', LIGHT_KINDS, {
    read: light => light.color ?? DEFAULT_LIGHT_COLOR,
    write: value => ({ color: value }),
  }),
  lightRow('intensity', 'Intensity', 'number', 'light', LIGHT_KINDS, {
    min: 0, max: 1e5, step: 0.1,
    read: light => light.intensity ?? 1,
    write: value => ({ intensity: value }),
  }),
  lightRow('radius', 'Radius', 'number', 'light', LIGHT_KINDS_WITH_RADIUS, {
    unit: 'm', min: 0.001, max: 1e6, step: 0.01,
    read: light => light.radius ?? 0.05,
    write: value => ({ radius: value }),
  }),
  lightRow('range', 'Range', 'number', 'light', LIGHT_KINDS_WITH_RADIUS, {
    unit: 'm', min: 0, max: 1e6, step: 0.5,
    read: light => light.range ?? 0,
    write: value => ({ range: value }),
  }),
  lightRow('width', 'Width', 'number', 'shape', ['area'], {
    unit: 'm', min: 0.001, max: 1e4, step: 0.1,
    read: light => light.width,
    write: value => ({ width: value }),
  }),
  lightRow('height', 'Height', 'number', 'shape', ['area'], {
    unit: 'm', min: 0.001, max: 1e4, step: 0.1,
    read: light => light.height,
    write: value => ({ height: value }),
  }),
  lightRow('angle', 'Angle', 'slider', 'shape', ['spot'], {
    name: 'Angle °', unit: '°', min: 1, max: 89, step: 1,
    read: light => Math.round(((light.angle ?? Math.PI / 4) * 180) / Math.PI),
    write: value => ({ angle: (value * Math.PI) / 180 }),
  }),
  lightRow('penumbra', 'Penumbra', 'slider', 'shape', ['spot'], {
    min: 0, max: 1, step: 0.01,
    read: light => light.penumbra ?? 0.15,
    write: value => ({ penumbra: value }),
  }),
  lightRow('ies', 'IES profile', 'select', 'shape', LIGHT_KINDS_WITH_IES, {
    choices: IES_CHOICES,
    preparation: value => (value ? { environment: { spotLights: [{ position: [0, 1, 0], direction: [0, -1, 0], ies: 'downlight' }] } } : null),
    read: light => (typeof light.ies === 'string' ? light.ies : light.ies ? CUSTOM_IES_CHOICE : null),
    write: value => ({
      ies: value === null ? undefined : value === CUSTOM_IES_CHOICE ? { angles: [...DEFAULT_CUSTOM_IES.angles], candela: [...DEFAULT_CUSTOM_IES.candela] } : value,
    }),
  }),
  lightRow('iesCustom', 'Custom IES', 'text', 'shape', LIGHT_KINDS_WITH_IES, {
    placeholder: '0:1, 45:0.5, 90:0',
    visibleWhen: light => typeof light.ies === 'object' && light.ies !== null,
    read: light => formatCustomIesProfile(light.ies),
    write: value => ({ ies: parseCustomIesProfile(value) }),
  }),
  lightRow('affects', 'Affects nodes', 'text', 'light', LIGHT_KINDS, {
    subgroup: 'lightLinking',
    clearable: true,
    placeholder: 'All nodes',
    read: light => formatNodeIdList(light.affects),
    write: value => ({ affects: parseNodeIdList(value) }),
  }),
  lightRow('castShadow', 'Shadow', 'toggle', 'shadow', LIGHT_KINDS, {
    read: light => light.castShadow === true,
    write: value => ({ castShadow: value }),
  }),
  lightRow('softFalloff', 'Soft falloff', 'toggle', 'shadow', LIGHT_KINDS_WITH_RADIUS, {
    read: light => light.softFalloff === true,
    write: value => ({ softFalloff: value }),
  }),
  lightRow('portal', 'Portal', 'toggle', 'shadow', ['area'], {
    read: light => light.portal === true,
    write: value => ({ portal: value }),
  }),
  lightRow('position', 'Position', 'vector', 'transform', LIGHT_KINDS, {
    name: 'Light position',
    unit: 'm', min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05,
    read: light => light.position,
    write: value => ({ position: value }),
  }),
  lightRow('direction', 'Direction', 'vector', 'transform', LIGHT_KINDS_WITH_DIRECTION, {
    name: 'Light direction',
    min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05,
    read: light => light.direction,
    write: value => ({ direction: value }),
  }),
];

const SUN_ROWS = [
  {
    id: 'direction', label: 'Direction', name: 'Sun direction', control: 'sunpad', section: 'sun', appliesTo: ['sun'],
    read: environment => environment.lightDirection ?? [0, 1, 0],
  },
  {
    id: 'keyIntensity', label: 'Strength', name: 'Sun strength', control: 'slider', section: 'sun', appliesTo: ['sun'],
    min: 0, max: 8, step: 0.1, motionProperty: 'intensity',
    read: environment => environment.keyIntensity ?? 1.5,
    write: value => ({ keyIntensity: value }),
  },
  {
    id: 'keyColor', label: 'Color', name: 'Sun color', control: 'colour', section: 'sun', appliesTo: ['sun'],
    motionProperty: 'color',
    read: environment => environment.keyColor ?? DEFAULT_LIGHT_COLOR,
    write: value => ({ keyColor: value }),
  },
  {
    id: 'sunAngularRadius', label: 'Size', name: 'Sun size', control: 'number', section: 'sun', appliesTo: ['sun'],
    unit: '°', displayScale: RADIANS_TO_DEGREES, displayStep: 0.05, min: 0.0005, max: 0.2, step: 0.0005,
    read: environment => environment.sunAngularRadius ?? DEFAULT_SUN_ANGULAR_RADIUS,
    write: value => ({ sunAngularRadius: value }),
  },
  {
    id: 'keyAffects', label: 'Affects nodes', name: 'Sun affects nodes', control: 'text', section: 'sun', subgroup: 'lightLinking', appliesTo: ['sun'],
    clearable: true, placeholder: 'All nodes',
    read: environment => formatNodeIdList(environment.keyAffects),
    write: value => ({ keyAffects: parseNodeIdList(value) ?? null }),
  },
];

const CAMERA_ROWS = [
  {
    id: 'projection', label: 'Orthographic', name: 'Ortho', control: 'toggle', section: 'lens', appliesTo: ['camera'],
    read: camera => camera.projection === 'orthographic',
    write: value => ({ projection: value ? 'orthographic' : 'perspective' }),
  },
  {
    id: 'focalLength', label: 'Focal length', name: 'Focal length mm', control: 'number', section: 'lens', appliesTo: ['camera'],
    unit: 'mm', min: 1, max: 10000, step: 1, visibleWhen: isPerspective,
    read: focalLengthOf,
    write: (value, camera) => ({ focalLength: value, sensorWidth: camera.sensorWidth ?? DEFAULT_SENSOR_WIDTH }),
  },
  {
    id: 'sensorWidth', label: 'Sensor width', name: 'Sensor width mm', control: 'number', section: 'lens', appliesTo: ['camera'],
    unit: 'mm', min: 1, max: 1000, step: 1, visibleWhen: isPerspective,
    read: camera => camera.sensorWidth ?? DEFAULT_SENSOR_WIDTH,
    write: (value, camera, context) => ({ focalLength: focalLengthOf(camera, context), sensorWidth: value }),
  },
  {
    id: 'fov', label: 'Field of view', control: 'slider', section: 'lens', appliesTo: ['camera'],
    unit: '°', min: 15, max: 110, step: 1, visibleWhen: isPerspective,
    read: (camera, context) => Math.round(cameraFieldOfView(camera, context.aspect)),
    write: value => ({ fov: value }),
  },
  {
    id: 'orthoScale', label: 'Size', name: 'Orthographic size', control: 'slider', section: 'lens', appliesTo: ['camera'],
    unit: 'm', min: 1, max: 40, step: 0.5, visibleWhen: camera => !isPerspective(camera),
    read: camera => camera.orthoScale ?? 6,
    write: value => ({ projection: 'orthographic', orthoScale: value }),
  },
  {
    id: 'near', label: 'Clip start', control: 'number', section: 'lens', appliesTo: ['camera'],
    unit: 'm', min: 0.0001, max: 1e6, step: 0.01,
    read: camera => camera.near ?? 0.1,
    write: value => ({ near: value }),
  },
  {
    id: 'far', label: 'Clip end', control: 'number', section: 'lens', appliesTo: ['camera'],
    unit: 'm', min: 0.001, max: 1e7, step: 1,
    read: camera => camera.far ?? 1000,
    write: value => ({ far: value }),
  },
  {
    id: 'shift', label: 'Shift', control: 'vector', section: 'lens', appliesTo: ['camera'],
    axes: 2, min: -1, max: 1, step: 0.01,
    read: camera => camera.shift ?? [0, 0],
    write: value => ({ shift: value }),
  },
  {
    // Off clears the f-stop and the focus distance together, as an emptied f-stop field always did; on writes the last f-stop shown, else the default.
    id: 'depthOfFieldOn', label: 'Depth of field', control: 'toggle', section: 'depthOfField', appliesTo: ['camera'],
    read: camera => camera.fStop !== undefined,
    write: (value, camera, context) => (value ? { fStop: context?.lastValueOf?.('fStop') ?? DEFAULT_F_STOP } : { fStop: undefined, focusDistance: undefined }),
  },
  {
    id: 'fStop', label: 'F-stop', control: 'number', section: 'depthOfField', appliesTo: ['camera'],
    min: 0.7, max: 64, step: 0.1, clearable: true, offValue: DEFAULT_F_STOP,
    enabledWhen: camera => camera.fStop !== undefined,
    read: camera => camera.fStop ?? null,
    write: value => (value === null ? { fStop: undefined, focusDistance: undefined } : { fStop: value }),
  },
  {
    id: 'focusDistance', label: 'Focus distance', control: 'number', section: 'depthOfField', appliesTo: ['camera'],
    unit: 'm', min: 0.001, max: 1e6, step: 0.1, enabledWhen: camera => camera.fStop !== undefined,
    read: camera => camera.focusDistance ?? distanceBetween(camera.eye, camera.target),
    write: value => ({ focusDistance: value }),
  },
  {
    id: 'eye', label: 'Eye', control: 'vector', section: 'transform', appliesTo: ['camera'],
    unit: 'm', min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05,
    read: camera => camera.eye,
    write: value => ({ eye: value }),
  },
  {
    id: 'target', label: 'Target', control: 'vector', section: 'transform', appliesTo: ['camera'],
    unit: 'm', min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05,
    read: camera => camera.target,
    write: value => ({ target: value }),
  },
];

// A row of the environment (kind world or quality): `field` is the environment field it reads and writes.
function environmentRow(field, label, control, kind, section, extra = {}) {
  return { id: field, label, control, section, appliesTo: [kind], write: value => ({ [field]: value }), ...extra };
}

function volumeFogRow(field, label, control, extra = {}) {
  return {
    id: `volumeFog.${field}`, label, control, section: 'atmosphere', appliesTo: ['world'],
    write: value => ({ volumeFog: { [field]: value } }),
    ...extra,
  };
}

function volumeFogOf(environment) {
  return environment.volumeFog ?? {};
}

const WORLD_ROWS = [
  environmentRow('hdri', 'HDRI', 'select', 'world', 'world', {
    choices: HDRI_CHOICES, read: environment => environment.hdri ?? null, preparation: value => ({ environment: { hdri: value } }),
  }),
  environmentRow('reflectionHdri', 'Reflection HDRI', 'select', 'world', 'world', {
    choices: HDRI_CHOICES, read: environment => environment.reflectionHdri ?? null, preparation: value => ({ environment: { reflectionHdri: value } }),
  }),
  environmentRow('keyFromHdri', 'Sun from HDRI', 'toggle', 'world', 'world', {
    enabledWhen: environment => Boolean(environment.hdri && !environment.sky),
    read: environment => environment.keyFromHdri === true,
  }),
  environmentRow('world', 'Show sky', 'toggle', 'world', 'world', { read: environment => environment.world === true }),
  environmentRow('ground', 'Ground', 'toggle', 'world', 'world', { read: environment => environment.ground !== false }),
  environmentRow('environmentIntensity', 'Strength', 'number', 'world', 'world', {
    name: 'HDRI strength', min: 0, max: 100, step: 0.05, read: environment => environment.environmentIntensity ?? 1,
  }),
  environmentRow('environmentRotation', 'Rotation', 'number', 'world', 'world', {
    name: 'HDRI rotation', unit: '°', displayScale: RADIANS_TO_DEGREES, displayStep: 1, min: -100, max: 100, step: 0.05, read: environment => environment.environmentRotation ?? 0,
  }),
  environmentRow('environmentDiffuseScale', 'Diffuse scale', 'number', 'world', 'world', {
    min: 0, max: 100, step: 0.05, read: environment => environment.environmentDiffuseScale ?? 1,
  }),
  environmentRow('skyTop', 'Sky top', 'colour', 'world', 'world', { read: environment => environment.skyTop ?? DEFAULT_LIGHT_COLOR }),
  environmentRow('skyBottom', 'Sky bottom', 'colour', 'world', 'world', { read: environment => environment.skyBottom ?? DEFAULT_LIGHT_COLOR }),
  environmentRow('daylight', 'Daylight', 'number', 'world', 'world', { min: 0, max: 100, step: 0.05, read: environment => environment.daylight ?? 1 }),
  environmentRow('fillIntensity', 'Fill', 'number', 'world', 'world', { name: 'Fill strength', min: 0, max: 100, step: 0.05, read: environment => environment.fillIntensity ?? 0 }),
  environmentRow('fillColor', 'Fill color', 'colour', 'world', 'world', {
    read: environment => (Array.isArray(environment.fillColor?.[0]) ? environment.fillColor[0] : environment.fillColor ?? DEFAULT_LIGHT_COLOR),
  }),
  environmentRow('ambientIntensity', 'Ambient', 'number', 'world', 'world', { name: 'Ambient strength', min: 0, max: 100, step: 0.05, read: environment => environment.ambientIntensity ?? 0 }),
  environmentRow('ambientColor', 'Ambient color', 'colour', 'world', 'world', {
    read: environment => (Array.isArray(environment.ambientColor) ? environment.ambientColor : environment.ambientColor?.sky ?? [0, 0, 0]),
  }),
  environmentRow('ambientMix', 'Ambient mix', 'slider', 'world', 'world', {
    min: 0, max: 1, step: 0.02,
    enabledWhen: environment => environment.ambientColor !== undefined,
    read: environment => environment.ambientMix ?? 0,
    write: (value, environment) => (environment.ambientColor === undefined ? { ambientColor: [0.2, 0.2, 0.2], ambientMix: value } : { ambientMix: value }),
  }),
  environmentRow('sky.enabled', 'Physical sky', 'toggle', 'world', 'world', {
    subgroup: 'physicalSky',
    preparation: value => (value ? { environment: { sky: { type: 'physical' } } } : null),
    read: isPhysicalSkyEnabled,
    write: value => ({ sky: value ? { type: 'physical' } : null }),
  }),
  environmentRow('sky.preset', 'Sky preset', 'select', 'world', 'world', {
    subgroup: 'physicalSky',
    choices: PHYSICAL_SKY_PRESET_CHOICES,
    enabledWhen: isPhysicalSkyEnabled,
    preparation: value => (value ? { environment: { sky: { type: 'physical', preset: value } } } : null),
    read: activePhysicalSkyPreset,
    write: value => (value ? { sky: { type: 'physical', preset: value } } : { sky: { type: 'physical' } }),
  }),
  environmentRow('sky.sunElevation', 'Sun elevation', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', unit: '°', min: -90, max: 90, step: 1,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.sunElevation ?? 45,
    write: (value, environment) => patchPhysicalSky(environment, { sunElevation: value }),
  }),
  environmentRow('sky.sunRotation', 'Sun rotation', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', unit: '°', min: -360, max: 360, step: 1,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.sunRotation ?? 0,
    write: (value, environment) => patchPhysicalSky(environment, { sunRotation: value }),
  }),
  environmentRow('sky.turbidity', 'Turbidity', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', min: 1, max: 10, step: 0.1,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.turbidity ?? 3,
    write: (value, environment) => patchPhysicalSky(environment, { turbidity: value }),
  }),
  environmentRow('sky.groundAlbedo', 'Ground albedo', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', min: 0, max: 1, step: 0.02,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.groundAlbedo ?? 0.3,
    write: (value, environment) => patchPhysicalSky(environment, { groundAlbedo: value }),
  }),
  environmentRow('sky.aerialPerspective', 'Aerial haze', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', min: 0, max: 4, step: 0.05,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.aerialPerspective ?? 1,
    write: (value, environment) => patchPhysicalSky(environment, { aerialPerspective: value }),
  }),
  environmentRow('sky.ozone', 'Ozone', 'slider', 'world', 'world', {
    subgroup: 'physicalSky', min: 0, max: 10, step: 0.1,
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.ozone ?? 1,
    write: (value, environment) => patchPhysicalSky(environment, { ozone: value }),
  }),
  environmentRow('sky.sunDisc', 'Sun disc', 'toggle', 'world', 'world', {
    subgroup: 'physicalSky',
    enabledWhen: isPhysicalSkyEnabled,
    read: environment => physicalSkyOf(environment)?.sunDisc !== false,
    write: (value, environment) => patchPhysicalSky(environment, { sunDisc: value }),
  }),
  environmentRow('sky.clockTime', 'Solar hour', 'number', 'world', 'world', {
    subgroup: 'physicalSky', name: 'Sky solar hour', min: 0, max: 24, step: 0.25, clearable: true, offValue: 12,
    enabledWhen: isPhysicalSkyEnabled,
    read: inferSolarHour,
    write: (value, environment) => {
      if (value === null) {
        return patchPhysicalSky(environment, { sunElevation: 45, sunRotation: 0 });
      }
      return patchPhysicalSky(environment, sunAnglesFromClock({ hours: value, latitude: 0, dayOfYear: 80, northOffset: 0 }));
    },
  }),
  environmentRow('sky.clouds.enabled', 'Sky clouds', 'toggle', 'world', 'world', {
    subgroup: 'skyClouds',
    preparation: value => (value ? { environment: { sky: { type: 'physical', clouds: { type: 'cumulus', coverage: 0.48 } } } } : null),
    read: hasSkyClouds,
    write: (value, environment) => (value ? patchSkyClouds(environment, {}) : patchPhysicalSky(environment, { clouds: null })),
  }),
  environmentRow('sky.clouds.type', 'Cloud type', 'select', 'world', 'world', {
    subgroup: 'skyClouds', choices: CLOUD_TYPE_CHOICES,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.type ?? 'cumulus',
    write: (value, environment) => patchSkyClouds(environment, { type: value }),
  }),
  environmentRow('sky.clouds.coverage', 'Coverage', 'slider', 'world', 'world', {
    subgroup: 'skyClouds', name: 'Cloud coverage', min: 0, max: 1, step: 0.02,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.coverage ?? 0.48,
    write: (value, environment) => patchSkyClouds(environment, { coverage: value }),
  }),
  environmentRow('sky.clouds.altitude', 'Altitude', 'number', 'world', 'world', {
    subgroup: 'skyClouds', name: 'Cloud altitude', unit: 'm', min: 100, max: 20000, step: 50,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.altitude ?? 1500,
    write: (value, environment) => patchSkyClouds(environment, { altitude: value }),
  }),
  environmentRow('sky.clouds.thickness', 'Thickness', 'number', 'world', 'world', {
    subgroup: 'skyClouds', name: 'Cloud thickness', unit: 'm', min: 50, max: 10000, step: 50,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.thickness ?? 950,
    write: (value, environment) => patchSkyClouds(environment, { thickness: value }),
  }),
  environmentRow('sky.clouds.density', 'Cloud density', 'slider', 'world', 'world', {
    subgroup: 'skyClouds', min: 0, max: 4, step: 0.05,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.density ?? 0.75,
    write: (value, environment) => patchSkyClouds(environment, { density: value }),
  }),
  environmentRow('sky.clouds.wind', 'Cloud wind', 'vector', 'world', 'world', {
    subgroup: 'skyClouds', axes: 2, min: -200, max: 200, step: 1,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.wind ?? [0, 0],
    write: (value, environment) => patchSkyClouds(environment, { wind: value }),
  }),
  environmentRow('sky.clouds.seed', 'Cloud seed', 'number', 'world', 'world', {
    subgroup: 'skyClouds', min: 0, max: 0x7fffffff, step: 1,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.seed ?? 1,
    write: (value, environment) => patchSkyClouds(environment, { seed: Math.round(value) }),
  }),
  environmentRow('sky.clouds.time', 'Cloud time', 'number', 'world', 'world', {
    subgroup: 'skyClouds', min: -1e6, max: 1e6, step: 0.5,
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.time ?? 0,
    write: (value, environment) => patchSkyClouds(environment, { time: value }),
  }),
  environmentRow('sky.clouds.shadows', 'Cloud shadows', 'toggle', 'world', 'world', {
    subgroup: 'skyClouds',
    enabledWhen: hasSkyClouds,
    read: environment => skyCloudsOf(environment)?.shadows === true,
    write: (value, environment) => patchSkyClouds(environment, { shadows: value }),
  }),
  environmentRow('wetness', 'Wetness', 'slider', 'world', 'world', {
    subgroup: 'wetness', min: 0, max: 1, step: 0.02,
    read: environment => environment.wetness ?? 0,
  }),
  environmentRow('puddles.enabled', 'Puddles', 'toggle', 'world', 'world', {
    subgroup: 'wetness',
    read: environment => Boolean(environment.puddles),
    write: value => ({ puddles: value ? { coverage: 0.5, from: 'height' } : null }),
  }),
  environmentRow('puddles.coverage', 'Puddle coverage', 'slider', 'world', 'world', {
    subgroup: 'wetness', min: 0, max: 1, step: 0.02,
    enabledWhen: environment => Boolean(environment.puddles),
    read: environment => environment.puddles?.coverage ?? 0.5,
    write: (value, environment) => ({ puddles: { ...(environment.puddles ?? { from: 'height' }), coverage: value } }),
  }),
  environmentRow('puddles.from', 'Puddle source', 'select', 'world', 'world', {
    subgroup: 'wetness', choices: PUDDLE_SOURCE_CHOICES,
    enabledWhen: environment => Boolean(environment.puddles),
    preparation: value => (value === 'cavity' ? { environment: { puddles: { coverage: 0.5, from: 'cavity' } } } : null),
    read: environment => environment.puddles?.from ?? 'height',
    write: (value, environment) => ({ puddles: { coverage: environment.puddles?.coverage ?? 0.5, from: value } }),
  }),
  environmentRow('rain.enabled', 'Rain', 'toggle', 'world', 'world', {
    subgroup: 'wetness',
    preparation: value => (value ? { environment: { rain: { intensity: 0.6 } } } : null),
    read: environment => Boolean(environment.rain),
    write: value => ({ rain: value ? { intensity: 0.6 } : null }),
  }),
  environmentRow('rain.intensity', 'Rain intensity', 'slider', 'world', 'world', {
    subgroup: 'wetness', min: 0, max: 1, step: 0.02,
    enabledWhen: environment => Boolean(environment.rain),
    read: environment => environment.rain?.intensity ?? 0.6,
    write: (value, environment) => ({ rain: { ...(environment.rain ?? {}), intensity: value } }),
  }),
  environmentRow('rain.density', 'Rain density', 'number', 'world', 'world', {
    subgroup: 'wetness', min: 100, max: 6000, step: 100,
    enabledWhen: environment => Boolean(environment.rain),
    read: environment => environment.rain?.density ?? 2400,
    write: (value, environment) => ({ rain: { ...(environment.rain ?? {}), density: Math.round(value) } }),
  }),
  environmentRow('rain.speed', 'Rain speed', 'number', 'world', 'world', {
    subgroup: 'wetness', min: 2, max: 40, step: 0.5,
    enabledWhen: environment => Boolean(environment.rain),
    read: environment => environment.rain?.speed ?? 16,
    write: (value, environment) => ({ rain: { ...(environment.rain ?? {}), speed: value } }),
  }),
  environmentRow('rain.splashes', 'Rain splashes', 'toggle', 'world', 'world', {
    subgroup: 'wetness',
    enabledWhen: environment => Boolean(environment.rain),
    read: environment => environment.rain?.splashes !== false,
    write: (value, environment) => ({ rain: { ...(environment.rain ?? {}), splashes: value } }),
  }),
  environmentRow('fogDensity', 'Density', 'slider', 'world', 'atmosphere', {
    name: 'Fog density', min: 0, max: 0.1, step: 0.002, read: environment => environment.fogDensity ?? 0 }),
  environmentRow('fogColor', 'Color', 'colour', 'world', 'atmosphere', {
    name: 'Fog color', read: environment => environment.fogColor ?? DEFAULT_LIGHT_COLOR }),
  volumeFogRow('density', 'Volume density', 'number', {
    min: 0, max: 10, step: 0.01, motionProperty: 'volumeFogDensity', read: environment => volumeFogOf(environment).density ?? 0,
  }),
  volumeFogRow('color', 'Volume color', 'colour', { read: environment => volumeFogOf(environment).color ?? DEFAULT_LIGHT_COLOR }),
  volumeFogRow('anisotropy', 'Anisotropy', 'slider', { min: -0.9, max: 0.9, step: 0.05, read: environment => volumeFogOf(environment).anisotropy ?? 0.3 }),
  volumeFogRow('steps', 'Steps', 'number', { name: 'Volume steps', min: 8, max: 48, step: 1, read: environment => volumeFogOf(environment).steps ?? 16 }),
  volumeFogRow('noiseAmount', 'Noise amount', 'slider', { min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).noiseAmount ?? 0.5 }),
  volumeFogRow('noiseScale', 'Noise scale', 'number', { unit: 'm', min: 0.001, max: 100, step: 0.05, read: environment => volumeFogOf(environment).noiseScale ?? 0.3 }),
  volumeFogRow('maxDistance', 'Volume distance', 'number', { unit: 'm', min: 0.01, max: 1e4, step: 1, read: environment => volumeFogOf(environment).maxDistance ?? 100 }),
  volumeFogRow('minimum', 'Bounds min', 'vector', { subgroup: 'volumeDetail', name: 'Volume bounds min', unit: 'm', min: -1e5, max: 1e5, step: 1, read: environment => volumeFogOf(environment).minimum ?? [-100, 0, -100] }),
  volumeFogRow('maximum', 'Bounds max', 'vector', { subgroup: 'volumeDetail', name: 'Volume bounds max', unit: 'm', min: -1e5, max: 1e5, step: 1, read: environment => volumeFogOf(environment).maximum ?? [100, 20, 100] }),
  volumeFogRow('ambient', 'Volume ambient', 'colour', { subgroup: 'volumeDetail', read: environment => volumeFogOf(environment).ambient ?? [0.03, 0.035, 0.04] }),
  volumeFogRow('drift', 'Volume drift', 'vector', { subgroup: 'volumeDetail', min: -100, max: 100, step: 0.05, read: environment => volumeFogOf(environment).drift ?? [0.03, 0, 0] }),
  volumeFogRow('heightFalloff', 'Height falloff', 'number', { subgroup: 'volumeDetail', min: 0, max: 1e5, step: 0.05, read: environment => volumeFogOf(environment).heightFalloff ?? 0 }),
  volumeFogRow('shadowAmbient', 'Shadow ambient', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.02, read: environment => volumeFogOf(environment).shadowAmbient ?? 0.25 }),
  volumeFogRow('detailOctaves', 'Detail octaves', 'number', { subgroup: 'volumeDetail', min: 1, max: 3, step: 1, read: environment => volumeFogOf(environment).detailOctaves ?? 1 }),
  volumeFogRow('detailAmount', 'Detail amount', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).detailAmount ?? 0.5 }),
  volumeFogRow('warp', 'Volume warp', 'slider', { subgroup: 'volumeDetail', min: 0, max: 4, step: 0.05, read: environment => volumeFogOf(environment).warp ?? 0 }),
  volumeFogRow('contrast', 'Volume contrast', 'slider', { subgroup: 'volumeDetail', min: 0, max: 4, step: 0.05, read: environment => volumeFogOf(environment).contrast ?? 1 }),
  volumeFogRow('profileSoftness', 'Profile softness', 'slider', { subgroup: 'volumeDetail', min: 0, max: 0.95, step: 0.05, read: environment => volumeFogOf(environment).profileSoftness ?? 0.5 }),
  volumeFogRow('keyScattering', 'Key scattering', 'number', { subgroup: 'volumeDetail', min: 0, max: 10, step: 0.1, read: environment => volumeFogOf(environment).keyScattering ?? 1 }),
  volumeFogRow('scatterOctaves', 'Scatter octaves', 'number', { subgroup: 'volumeDetail', min: 1, max: 4, step: 1, read: environment => volumeFogOf(environment).scatterOctaves ?? 1 }),
  volumeFogRow('multiScatter', 'Multi scatter', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).multiScatter ?? 0.5 }),
  volumeFogRow('multiExtinction', 'Multi extinction', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).multiExtinction ?? 0.5 }),
  volumeFogRow('multiAnisotropy', 'Multi anisotropy', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).multiAnisotropy ?? 0.5 }),
  volumeFogRow('keyTransmittance', 'Key transmit', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).keyTransmittance ?? 0 }),
  volumeFogRow('surfaceTransmittance', 'Surface transmit', 'slider', { subgroup: 'volumeDetail', min: 0, max: 1, step: 0.05, read: environment => volumeFogOf(environment).surfaceTransmittance ?? 0 }),
  volumeFogRow('beamRadius', 'Beam radius', 'number', { subgroup: 'volumeDetail', unit: 'm', min: 0, max: 20, step: 0.1, read: environment => volumeFogOf(environment).beamRadius ?? 0 }),
];

const QUALITY_ROWS = [
  environmentRow('objectReflections', 'Object reflections', 'toggle', 'quality', 'quality', { read: environment => environment.objectReflections !== false }),
  environmentRow('floorSkyTrace', 'Floor sky trace', 'toggle', 'quality', 'quality', { read: environment => environment.floorSkyTrace !== false }),
  environmentRow('resolveCoplanar', 'Resolve coplanar', 'toggle', 'quality', 'quality', {
    read: environment => environment.resolveCoplanar !== false,
    write: value => ({ resolveCoplanar: value ? 'offset' : false }),
  }),
  environmentRow('shadowCascades', 'Shadow cascades', 'number', 'quality', 'quality', { min: 0, max: 4, step: 1, read: environment => environment.shadowCascades ?? 0 }),
  environmentRow('sunBounce', 'Sun bounce', 'number', 'quality', 'quality', { min: 0, max: 100, step: 0.1, read: environment => environment.sunBounce ?? DEFAULT_SUN_BOUNCE }),
  environmentRow('specularAntiAliasing', 'Specular AA', 'number', 'quality', 'quality', {
    min: 0, max: MAXIMUM_SPECULAR_ANTI_ALIASING, step: 0.1, read: environment => environment.specularAntiAliasing ?? DEFAULT_SPECULAR_ANTI_ALIASING,
  }),
];

function effectRow(field, label, control, section, extra = {}) {
  return { id: field, label, control, section, appliesTo: ['effects'], write: value => ({ [field]: value }), ...extra };
}

// A patch replaces the depth of field and motion blur groups whole, so their rows write the group with the one field changed.
function effectGroupRow(group, field, label, control, extra = {}) {
  return {
    id: `${group}.${field}`, label, control, section: 'effects', appliesTo: ['effects'],
    write: (value, effects) => ({ [group]: { ...effects[group], [field]: value } }),
    ...extra,
  };
}

const EFFECT_ROWS = [
  effectRow('exposure', 'Exposure', 'slider', 'film', { min: 0.2, max: 3, step: 0.05, read: effects => effects.exposure ?? 1 }),
  effectRow('contrast', 'Contrast', 'slider', 'film', { min: 0.4, max: 1.8, step: 0.02, read: effects => effects.contrast ?? 1 }),
  effectRow('saturation', 'Saturation', 'slider', 'film', { min: 0, max: 2, step: 0.02, read: effects => effects.saturation ?? 1 }),
  effectRow('temperature', 'Temperature', 'slider', 'film', { min: -1, max: 1, step: 0.01, read: effects => effects.temperature ?? 0 }),
  effectRow('vignette', 'Vignette', 'slider', 'film', { min: 0, max: 1, step: 0.01, read: effects => effects.vignette ?? 0 }),
  effectRow('grain', 'Grain', 'slider', 'film', { min: 0, max: 0.1, step: 0.002, read: effects => effects.grain ?? 0 }),
  effectRow('dither', 'Dither', 'toggle', 'film', { read: effects => effects.dither === true }),
  effectRow('ambientOcclusion', 'Ambient occlusion', 'slider', 'effects', { min: 0, max: 1, step: 0.02, read: effects => effects.ambientOcclusion ?? 0 }),
  effectRow('ambientOcclusionRadius', 'AO radius', 'number', 'effects', { unit: 'm', min: 0.01, max: 100, step: 0.05, read: effects => effects.ambientOcclusionRadius ?? 0.5 }),
  effectGroupRow('bloom', 'strength', 'Bloom', 'slider', { min: 0, max: 8, step: 0.02, read: effects => effects.bloom?.strength ?? 0 }),
  effectGroupRow('bloom', 'threshold', 'Bloom threshold', 'number', { min: 0, max: 10, step: 0.05, read: effects => effects.bloom?.threshold ?? 1 }),
  effectGroupRow('bloom', 'radius', 'Bloom radius', 'number', { min: 0.1, max: 16, step: 0.05, read: effects => effects.bloom?.radius ?? 1 }),
  effectGroupRow('bloom', 'keepHue', 'Keep bloom hue', 'toggle', { read: effects => effects.bloom?.keepHue === true }),
  effectGroupRow('depthOfField', 'blur', 'DoF blur', 'slider', { min: 0, max: 1, step: 0.02, read: effects => effects.depthOfField?.blur ?? 0 }),
  effectGroupRow('depthOfField', 'focusDistance', 'DoF focus', 'number', {
    unit: 'm', min: 0.01, max: 1e5, step: 0.1, motionProperty: 'focusDistance', read: effects => effects.depthOfField?.focusDistance ?? 5,
  }),
  effectGroupRow('motionBlur', 'shutter', 'Shutter', 'slider', { min: 0, max: 0.5, step: 0.01, read: effects => effects.motionBlur?.shutter ?? 0 }),
  effectGroupRow('motionBlur', 'objects', 'Object blur', 'slider', { min: 0, max: 1, step: 0.02, read: effects => effects.motionBlur?.objects ?? 0 }),
];

function shadowRow(field, label, control, extra = {}) {
  return { id: field, label, control, section: 'sceneShadow', appliesTo: ['shadow'], write: value => ({ [field]: value }), ...extra };
}

const SHADOW_ROWS = [
  shadowRow('target', 'Target', 'vector', { name: 'Shadow target', unit: 'm', min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05, read: shadow => shadow.target ?? [0, 1, 0] }),
  shadowRow('extent', 'Extent', 'number', { name: 'Shadow extent', unit: 'm', min: 0.01, max: 1e5, step: 0.1, read: shadow => shadow.extent ?? 3.5 }),
  shadowRow('distance', 'Distance', 'number', { name: 'Shadow distance', unit: 'm', min: 0.01, max: 1e6, step: 0.1, read: shadow => shadow.distance ?? 8 }),
  shadowRow('near', 'Clip start', 'number', { name: 'Shadow clip start', unit: 'm', min: 0.001, max: 1e6, step: 0.01, read: shadow => shadow.near ?? 0.1 }),
  shadowRow('far', 'Clip end', 'number', { name: 'Shadow clip end', unit: 'm', min: 0.001, max: 1e6, step: 0.5, read: shadow => shadow.far ?? 15 }),
  shadowRow('hard', 'Hard shadows', 'toggle', { name: 'Hard sun shadows', read: shadow => shadow.hard === true }),
];

// The frame sizes people pick most: a wide film, 4K, a phone story, a square post and a portrait post. Any other size reads as Custom.
const OUTPUT_SIZE_CHOICES = Object.freeze([
  { value: '1920x1080', label: '1080p' },
  { value: '3840x2160', label: '4K' },
  { value: '1280x720', label: '720p' },
  { value: '1080x1920', label: '9:16' },
  { value: '1080x1080', label: '1:1' },
  { value: '1080x1350', label: '4:5' },
  { value: 'custom', label: 'Custom' },
]);

function outputSizeChoice(output) {
  const size = `${output.width}x${output.height}`;
  return OUTPUT_SIZE_CHOICES.some(choice => choice.value === size) ? size : 'custom';
}

function outputSizeFromChoice(value) {
  const [width, height] = String(value).split('x').map(Number);
  return Number.isInteger(width) && Number.isInteger(height) ? { width, height } : {};
}

function outputRow(field, label, control, extra = {}) {
  return { id: field, label, control, section: 'output', appliesTo: ['output'], write: value => ({ [field]: value }), ...extra };
}

const OUTPUT_ROWS = [
  outputRow('size', 'Size', 'select', { name: 'Output size', choices: OUTPUT_SIZE_CHOICES, read: output => outputSizeChoice(sceneOutputOf({ output: output.width ? output : null })), write: outputSizeFromChoice }),
  outputRow('width', 'Width', 'number', { name: 'Output width', unit: 'px', min: SCENE_OUTPUT_LIMITS.minimumSide, max: SCENE_OUTPUT_LIMITS.maximumSide, step: 1, read: output => output.width ?? DEFAULT_SCENE_OUTPUT.width }),
  outputRow('height', 'Height', 'number', { name: 'Output height', unit: 'px', min: SCENE_OUTPUT_LIMITS.minimumSide, max: SCENE_OUTPUT_LIMITS.maximumSide, step: 1, read: output => output.height ?? DEFAULT_SCENE_OUTPUT.height }),
  outputRow('fps', 'Frame rate', 'number', { name: 'Output frame rate', unit: 'fps', min: 1, max: SCENE_OUTPUT_LIMITS.maximumFps, step: 1, read: output => output.fps ?? DEFAULT_SCENE_OUTPUT.fps }),
];

export const PROPERTY_FIELDS = Object.freeze([
  ...CAMERA_ROWS, ...SUN_ROWS, ...LIGHT_ROWS, ...WORLD_ROWS, ...EFFECT_ROWS, ...QUALITY_ROWS, ...SHADOW_ROWS, ...OUTPUT_ROWS,
].map(row => Object.freeze(row)));

/** The rows that apply to one kind of scene object, in the order the panel shows them. */
export function propertyFieldsFor(kind) {
  return PROPERTY_FIELDS.filter(field => field.appliesTo.includes(kind));
}

/** The rows of a kind grouped under their section titles, in panel order. */
export function propertySectionsFor(kind) {
  const sections = [];
  for (const field of propertyFieldsFor(kind)) {
    const title = PROPERTY_SECTIONS[field.section];
    let section = sections.find(candidate => candidate.title === title);
    if (!section) {
      section = { id: field.section, title, fields: [] };
      sections.push(section);
    }
    section.fields.push(field);
  }
  return sections;
}

/** The name a motion track or driver gives this field. */
export function motionPropertyOf(field) {
  return field.motionProperty ?? field.id;
}

/** Whether a row can be edited now: a row that names `enabledWhen` stays on screen, dimmed, while its condition fails. */
export function propertyIsEnabled(field, source) {
  return field.enabledWhen ? field.enabledWhen(source) : true;
}

export function propertyIsVisible(field, source) {
  return field.visibleWhen ? field.visibleWhen(source) : true;
}

export const MIXED_PROPERTY_LABEL = 'Mixed';

/** Summarizes a list of field values across a selection as `{ value, mixed }`. */
export function summarizeSharedPropertyValues(values, isEqual = Object.is) {
  if (!Array.isArray(values) || values.length === 0) {
    return { value: undefined, mixed: false };
  }
  const first = values[0];
  const mixed = values.slice(1).some(candidate => !isEqual(first, candidate));
  return { value: first, mixed };
}
