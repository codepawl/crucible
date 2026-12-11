import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createPropertyPanel } from '../src/studio-property-panel.js';
import { STUDIO_ICON_PATHS } from '../src/studio-icons.js';
import { installStudioDom } from './support/studio-dom.mjs';
import { cameraFieldOfView } from '../src/camera.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { registerCatalogEnvironment } from '../src/look-catalog.js';
import { tinyHdrBytes } from './helpers/tiny-hdr.js';
import {
  PROPERTY_FIELDS,
  PROPERTY_SUBGROUPS,
  formatCustomIesProfile,
  formatNodeIdList,
  formatPropertyNumber,
  choiceDisplayLabel,
  hdriChoiceLabel,
  motionPropertyOf,
  outputAspectOf,
  parseCustomIesProfile,
  parseNodeIdList,
  propertyDisplayRange,
  propertyDisplayValue,
  propertyFieldsFor,
  propertyIsEnabled,
  propertyIsVisible,
  propertyNameOf,
  propertySectionsFor,
  propertyStoredValue,
  propertyValueText,
} from '../src/studio-properties.js';

const EXPECTED_FIELDS = {
  point: ['color', 'intensity', 'radius', 'range', 'affects', 'castShadow', 'softFalloff', 'position'],
  spot: ['color', 'intensity', 'radius', 'range', 'angle', 'penumbra', 'ies', 'iesCustom', 'affects', 'castShadow', 'softFalloff', 'position', 'direction'],
  area: ['color', 'intensity', 'width', 'height', 'ies', 'iesCustom', 'affects', 'castShadow', 'portal', 'position', 'direction'],
  sun: ['direction', 'keyIntensity', 'keyColor', 'sunAngularRadius', 'keyAffects'],
  world: [
    'hdri', 'reflectionHdri', 'keyFromHdri', 'world', 'ground', 'environmentIntensity', 'environmentRotation', 'environmentDiffuseScale',
    'skyTop', 'skyBottom', 'daylight', 'fillIntensity', 'fillColor', 'ambientIntensity', 'ambientColor', 'ambientMix',
    'sky.enabled', 'sky.preset', 'sky.sunElevation', 'sky.sunRotation', 'sky.turbidity', 'sky.groundAlbedo', 'sky.aerialPerspective', 'sky.ozone', 'sky.sunDisc', 'sky.clockTime',
    'sky.clouds.enabled', 'sky.clouds.type', 'sky.clouds.coverage', 'sky.clouds.altitude', 'sky.clouds.thickness', 'sky.clouds.density', 'sky.clouds.wind', 'sky.clouds.seed', 'sky.clouds.time', 'sky.clouds.shadows',
    'wetness', 'puddles.enabled', 'puddles.coverage', 'puddles.from', 'rain.enabled', 'rain.intensity', 'rain.density', 'rain.speed', 'rain.splashes',
    'fogDensity', 'fogColor', 'volumeFog.density', 'volumeFog.color', 'volumeFog.anisotropy', 'volumeFog.steps', 'volumeFog.noiseAmount', 'volumeFog.noiseScale', 'volumeFog.maxDistance',
    'volumeFog.minimum', 'volumeFog.maximum', 'volumeFog.ambient', 'volumeFog.drift', 'volumeFog.heightFalloff', 'volumeFog.shadowAmbient',
    'volumeFog.detailOctaves', 'volumeFog.detailAmount', 'volumeFog.warp', 'volumeFog.contrast', 'volumeFog.profileSoftness', 'volumeFog.keyScattering',
    'volumeFog.scatterOctaves', 'volumeFog.multiScatter', 'volumeFog.multiExtinction', 'volumeFog.multiAnisotropy', 'volumeFog.keyTransmittance', 'volumeFog.surfaceTransmittance', 'volumeFog.beamRadius',
  ],
  quality: ['objectReflections', 'floorSkyTrace', 'resolveCoplanar', 'shadowCascades', 'sunBounce', 'specularAntiAliasing'],
  effects: [
    'exposure', 'contrast', 'saturation', 'temperature', 'vignette', 'grain', 'dither', 'ambientOcclusion', 'ambientOcclusionRadius',
    'bloom.strength', 'bloom.threshold', 'bloom.radius', 'bloom.keepHue', 'depthOfField.blur', 'depthOfField.focusDistance', 'motionBlur.shutter', 'motionBlur.objects',
  ],
  shadow: ['target', 'extent', 'distance', 'near', 'far', 'hard'],
  camera: ['projection', 'focalLength', 'sensorWidth', 'fov', 'orthoScale', 'near', 'far', 'shift', 'depthOfFieldOn', 'fStop', 'focusDistance', 'eye', 'target'],
};

const CONTEXT = { aspect: 16 / 9 };

registerCatalogEnvironment('sky-clouds', parseRadianceHdr(tinyHdrBytes()));
registerCatalogEnvironment('studio-softbox', parseRadianceHdr(tinyHdrBytes()));
const SUNNY_HDRI_ID = 'f'.repeat(64);
{
  const width = 64;
  const height = 32;
  const data = new Float32Array(width * height * 3);
  const sunDirection = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4), 0];
  const discCosine = Math.cos((5 * Math.PI) / 180);
  for (let row = 0; row < height; row += 1) {
    const polar = ((row + 0.5) / height) * Math.PI;
    for (let column = 0; column < width; column += 1) {
      const azimuth = ((column + 0.5) / width) * 2 * Math.PI;
      const direction = [Math.sin(polar) * Math.cos(azimuth), Math.cos(polar), Math.sin(polar) * Math.sin(azimuth)];
      const cosine = direction[0] * sunDirection[0] + direction[1] * sunDirection[1] + direction[2] * sunDirection[2];
      const color = cosine > discCosine ? [500, 450, 350] : [0.3, 0.4, 0.6];
      data.set(color, (row * width + column) * 3);
    }
  }
  registerCatalogEnvironment(SUNNY_HDRI_ID, { width, height, data });
}

function makeRecipe({ motion, effects } = {}) {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'g_box', type: 'box' }],
    materials: [{ id: 'm_box', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'box', geometry: 'g_box', material: 'm_box' }],
    camera: { eye: [0, 2, 10], target: [0, 0, 0] },
    environment: {
      setup: 'studio',
      lightDirection: [0, 2, 0],
      pointLights: [{ position: [2.2, 3, 2.2], color: [1, 0.96, 0.9], intensity: 2.5, radius: 0.14, range: 14, castShadow: true }],
      spotLights: [{ position: [2.8, 3.8, 2.8], direction: [-2.8, -3.2, -2.8], angle: 0.65, penumbra: 0.25, color: [1, 0.96, 0.9], intensity: 4, radius: 0.12, range: 16, castShadow: true }],
      areaLights: [{ position: [0, 3.2, 0], direction: [0, -1, 0], width: 2, height: 2, color: [1, 0.96, 0.9], intensity: 4 }],
    },
  };
  if (effects) {
    recipe.effects = effects;
  }
  if (motion) {
    recipe.motion = motion;
  }
  return recipe;
}

function makeController(options) {
  return createStudioController({ scene: createAgentScene(makeRecipe(options)) });
}

// One value per row that differs from what a fresh light or camera holds, and is valid for it.
const SAMPLE_VALUES = {
  color: [0.2, 0.4, 0.6],
  intensity: 7.5,
  radius: 0.4,
  range: 9,
  width: 3.5,
  height: 1.5,
  angle: 30,
  penumbra: 0.5,
  ies: 'downlight',
  iesCustom: '0:1, 45:0.5, 90:0',
  affects: 'box',
  castShadow: false,
  softFalloff: true,
  portal: true,
  position: [1.5, 2.5, 3.5],
  direction: [0.5, -1, 0.25],
  keyIntensity: 3.2,
  keyColor: [0.9, 0.8, 0.7],
  sunAngularRadius: 0.02,
  keyAffects: 'box',
  projection: true,
  focalLength: 85,
  sensorWidth: 24,
  fov: 60,
  orthoScale: 12,
  near: 0.3,
  far: 250,
  shift: [0.1, -0.2],
  depthOfFieldOn: true,
  fStop: 4,
  focusDistance: 6,
  eye: [3, 2, 8],
  target: [0.5, 0.5, 0],
};

test('the property table has a row for every light, sun and camera field a person edits', () => {
  for (const [kind, expectedIds] of Object.entries(EXPECTED_FIELDS)) {
    const ids = propertyFieldsFor(kind).map(field => field.id);
    for (const id of expectedIds) {
      assert.ok(ids.includes(id), `${kind} has no ${id} row`);
    }
  }
  for (const field of PROPERTY_FIELDS) {
    assert.ok(['select', 'number', 'slider', 'colour', 'toggle', 'vector', 'sunpad', 'text'].includes(field.control), `${field.id} control ${field.control}`);
    assert.ok(field.label.length > 0 && field.label.length <= 20, `${field.id} label is short`);
    if (field.control === 'number' || field.control === 'slider') {
      assert.ok(field.min < field.max && field.step > 0, `${field.id} range`);
    }
    if (field.subgroup) {
      assert.ok(Object.hasOwn(PROPERTY_SUBGROUPS, field.subgroup), `${field.id} subgroup ${field.subgroup} is registered`);
    }
  }
  assert.deepEqual(propertySectionsFor('spot').map(section => section.title), ['Light', 'Shape', 'Shadows', 'Transform']);
  assert.deepEqual(propertySectionsFor('camera').map(section => section.title), ['Lens', 'Depth of field', 'Transform']);
  assert.deepEqual(propertySectionsFor('world').map(section => section.title), ['World', 'Fog']);
  assert.deepEqual(propertySectionsFor('effects').map(section => section.title), ['Film', 'Effects']);
  assert.deepEqual(propertySectionsFor('quality').map(section => section.title), ['Quality']);
  assert.deepEqual(propertySectionsFor('shadow').map(section => section.title), ['Shadows']);
});

const SCENE_SAMPLE_VALUES = {
  hdri: 'sky-clouds', reflectionHdri: 'studio-softbox', keyFromHdri: true, world: true, ground: false, environmentIntensity: 2, environmentRotation: 1.5, environmentDiffuseScale: 1.5,
  skyTop: [0.2, 0.3, 0.4], skyBottom: [0.5, 0.4, 0.3], daylight: 0.5, fillIntensity: 0.7, fillColor: [0.4, 0.5, 0.6], ambientIntensity: 0.6, ambientColor: [0.2, 0.25, 0.3], ambientMix: 0.5,
  'sky.enabled': true, 'sky.preset': 'golden-hour', 'sky.sunElevation': 22, 'sky.sunRotation': 140, 'sky.turbidity': 4.5, 'sky.groundAlbedo': 0.4, 'sky.aerialPerspective': 1.5, 'sky.ozone': 2.5, 'sky.sunDisc': false, 'sky.clockTime': 15,
  'sky.clouds.enabled': true, 'sky.clouds.type': 'stratus', 'sky.clouds.coverage': 0.65, 'sky.clouds.altitude': 2000, 'sky.clouds.thickness': 700, 'sky.clouds.density': 1.2, 'sky.clouds.wind': [10, -4], 'sky.clouds.seed': 42, 'sky.clouds.time': 12.5, 'sky.clouds.shadows': true,
  wetness: 0.6, 'puddles.enabled': true, 'puddles.coverage': 0.7, 'puddles.from': 'cavity', 'rain.enabled': true, 'rain.intensity': 0.8, 'rain.density': 3200, 'rain.speed': 20, 'rain.splashes': false,
  fogDensity: 0.03, fogColor: [0.1, 0.2, 0.3],
  'volumeFog.density': 0.4, 'volumeFog.color': [0.5, 0.5, 0.6], 'volumeFog.anisotropy': 0.5, 'volumeFog.steps': 24,
  'volumeFog.noiseAmount': 0.8, 'volumeFog.noiseScale': 0.7, 'volumeFog.maxDistance': 50,
  'volumeFog.minimum': [-50, 0, -50], 'volumeFog.maximum': [50, 15, 50], 'volumeFog.ambient': [0.1, 0.12, 0.15], 'volumeFog.drift': [0.2, 0.1, -0.1],
  'volumeFog.heightFalloff': 0.4, 'volumeFog.shadowAmbient': 0.3, 'volumeFog.detailOctaves': 2, 'volumeFog.detailAmount': 0.7,
  'volumeFog.warp': 0.6, 'volumeFog.contrast': 1.4, 'volumeFog.profileSoftness': 0.3, 'volumeFog.keyScattering': 1.8,
  'volumeFog.scatterOctaves': 3, 'volumeFog.multiScatter': 0.6, 'volumeFog.multiExtinction': 0.4, 'volumeFog.multiAnisotropy': 0.7,
  'volumeFog.keyTransmittance': 0.5, 'volumeFog.surfaceTransmittance': 0.4, 'volumeFog.beamRadius': 2.5,
  objectReflections: false, floorSkyTrace: false, resolveCoplanar: false, shadowCascades: 3, sunBounce: 2, specularAntiAliasing: 2,
  exposure: 1.5, contrast: 1.2, saturation: 0.7, temperature: 0.2, vignette: 0.3, grain: 0.05, dither: false, ambientOcclusion: 0.5, ambientOcclusionRadius: 2,
  'bloom.strength': 0.8, 'bloom.threshold': 2, 'bloom.radius': 2, 'bloom.keepHue': true, 'depthOfField.blur': 0.4, 'depthOfField.focusDistance': 7,
  'motionBlur.shutter': 0.3, 'motionBlur.objects': 0.5,
  target: [1, 2, 3], extent: 6, distance: 10, near: 0.5, far: 30, hard: true,
};

function writeSceneRecord(controller, kind, patch) {
  if (kind === 'effects') {
    controller.updateLook({ effects: patch });
  } else if (kind === 'shadow') {
    controller.updateSceneShadow(patch);
  } else {
    controller.updateLook({ environment: patch });
  }
}

test('every world, quality, effects and shadow row writes its recipe field in one undo step and reads it back', () => {
  const controller = makeController({ effects: { dither: true } });
  for (const kind of ['world', 'quality', 'effects', 'shadow']) {
    for (const field of propertyFieldsFor(kind)) {
      assert.ok(Object.hasOwn(SCENE_SAMPLE_VALUES, field.id), `${kind} ${field.id} has a sample value`);
      if (field.id === 'keyFromHdri') {
        controller.updateLook({ environment: { hdri: SUNNY_HDRI_ID } });
      }
      const before = controller.exportRecipe();
      const description = controller.describeSceneObject(kind);
      assert.equal(description.kind, kind);
      writeSceneRecord(controller, kind, field.write(SCENE_SAMPLE_VALUES[field.id], description.source, CONTEXT));
      assert.deepEqual(field.read(controller.describeSceneObject(kind).source, CONTEXT), SCENE_SAMPLE_VALUES[field.id], `${kind} ${field.id}`);
      assert.equal(controller.undo(), true);
      assert.deepEqual(controller.exportRecipe(), before, `${kind} ${field.id} is one undo step`);
      if (field.id === 'keyFromHdri') {
        controller.undo();
      }
    }
  }
});

test('the depth of field rows keep the other fields of their group', () => {
  const controller = makeController();
  controller.updateLook({ effects: { depthOfField: { blur: 0.5, focusDistance: 9 } } });
  const blurRow = propertyFieldsFor('effects').find(field => field.id === 'depthOfField.blur');
  controller.updateLook({ effects: blurRow.write(0.2, controller.describeSceneObject('effects').source, CONTEXT) });
  assert.deepEqual(controller.exportRecipe().effects.depthOfField, { blur: 0.2, focusDistance: 9 });
});

test('the HDRI row clears the choice with None and offers the bundled names', () => {
  const controller = makeController();
  const hdriRow = propertyFieldsFor('world').find(field => field.id === 'hdri');
  assert.deepEqual(hdriRow.choices.map(choice => choice.value), [null, 'sky-clouds', 'studio-softbox']);
  controller.updateLook({ environment: hdriRow.write('studio-softbox') });
  assert.equal(hdriRow.read(controller.describeSceneObject('world').source), 'studio-softbox');
  controller.updateLook({ environment: hdriRow.write(null) });
  assert.equal(hdriRow.read(controller.describeSceneObject('world').source), null);
  const catalogId = 'a'.repeat(64);
  registerCatalogEnvironment(catalogId, parseRadianceHdr(tinyHdrBytes()));
  controller.updateLook({ environment: hdriRow.write(catalogId) });
  assert.equal(hdriRow.read(controller.describeSceneObject('world').source), catalogId, 'a catalog file the list lacks is still read');
});

test('a shadow box the renderer cannot use is refused and leaves the recipe alone', () => {
  const controller = makeController();
  const before = controller.exportRecipe();
  assert.throws(() => controller.updateSceneShadow({ near: 50, far: 10 }), /near/i);
  assert.throws(() => controller.updateSceneShadow('wide'), /patch object/);
  assert.deepEqual(controller.exportRecipe(), before);
  assert.equal(controller.canUndo, false);
});

test('fields an environment or effects track drives are reported per panel', () => {
  const controller = makeController({
    effects: { depthOfField: { blur: 0.5, focusDistance: 5 } },
    motion: {
      duration: 2,
      loop: false,
      tracks: [
        { kind: 'environment', property: 'fogDensity', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 0 }, { time: 2, value: 0.05 }] },
        { kind: 'environment', property: 'volumeFogDensity', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 0 }, { time: 2, value: 0.5 }] },
        { kind: 'environment', property: 'skyTop', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0.1, 0.2, 0.3] }, { time: 2, value: [0.3, 0.2, 0.1] }] },
        { kind: 'effects', property: 'exposure', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 1 }, { time: 2, value: 2 }] },
        { kind: 'effects', property: 'focusDistance', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 2 }, { time: 2, value: 8 }] },
      ],
    },
  });
  const drivenIds = kind => propertyFieldsFor(kind)
    .filter(field => controller.describeSceneObject(kind).drivenProperties.has(motionPropertyOf(field)))
    .map(field => field.id);
  assert.deepEqual(drivenIds('world'), ['skyTop', 'fogDensity', 'volumeFog.density']);
  assert.deepEqual(drivenIds('effects'), ['exposure', 'depthOfField.focusDistance']);
  assert.deepEqual(drivenIds('quality'), []);
  assert.deepEqual(drivenIds('shadow'), []);
});

test('an outside change to the environment, effects or shadow shows in what the rows read', () => {
  const controller = makeController();
  const outsideRecipe = controller.exportRecipe();
  outsideRecipe.environment.fogDensity = 0.07;
  outsideRecipe.effects.vignette = 0.4;
  outsideRecipe.shadow.extent = 9;
  controller.loadRecipe(outsideRecipe);
  const read = (kind, id) => propertyFieldsFor(kind).find(field => field.id === id).read(controller.describeSceneObject(kind).source, CONTEXT);
  assert.equal(read('world', 'fogDensity'), 0.07);
  assert.equal(read('effects', 'vignette'), 0.4);
  assert.equal(read('shadow', 'extent'), 9);
});

test('every light row writes its field in one undo step and reads it back', () => {
  const controller = makeController();
  for (const kind of ['point', 'spot', 'area']) {
    const key = `${kind}:0`;
    for (const field of propertyFieldsFor(kind)) {
      const before = controller.exportRecipe();
      const description = controller.describeSceneObject(key);
      const patch = field.write(SAMPLE_VALUES[field.id], description.source, CONTEXT);
      controller.updateSceneLight(key, patch);
      const after = controller.describeSceneObject(key);
      const shown = field.read(after.source, CONTEXT);
      if (field.id === 'angle') {
        assert.equal(shown, 30, `${key} ${field.id}`);
      } else {
        assert.deepEqual(shown, SAMPLE_VALUES[field.id], `${key} ${field.id}`);
      }
      controller.undo();
      assert.deepEqual(controller.exportRecipe(), before, `${key} ${field.id} is one undo step`);
      controller.updateSceneLight(key, patch);
    }
  }
});

test('the sun rows write the environment in one undo step', () => {
  const controller = makeController();
  for (const field of propertyFieldsFor('sun').filter(row => row.write)) {
    const before = controller.exportRecipe();
    controller.updateLook({ environment: field.write(SAMPLE_VALUES[field.id], controller.describeSceneObject('sun').source, CONTEXT) });
    assert.deepEqual(field.read(controller.describeSceneObject('sun').source, CONTEXT), SAMPLE_VALUES[field.id], field.id);
    controller.undo();
    assert.deepEqual(controller.exportRecipe(), before, `${field.id} is one undo step`);
  }
});

test('the camera rows write the recipe camera in one undo step', () => {
  const controller = makeController();
  for (const field of propertyFieldsFor('camera')) {
    const before = controller.exportRecipe();
    if (field.id === 'focusDistance') {
      controller.updateSceneCamera({ fStop: 2.8 });
    }
    const afterSetup = controller.exportRecipe();
    const description = controller.describeSceneObject('camera');
    controller.updateSceneCamera(field.write(field.id === 'orthoScale' ? 12 : SAMPLE_VALUES[field.id], description.source, CONTEXT));
    const camera = controller.exportRecipe().camera;
    if (field.id === 'projection') {
      assert.equal(camera.projection, 'orthographic');
      assert.ok(camera.orthoScale > 0, 'the switch gives the orthographic view a size');
    } else if (field.id === 'depthOfFieldOn') {
      assert.equal(camera.fStop, 2.8, 'switching depth of field on writes the default f-stop');
    } else if (field.id === 'focalLength') {
      assert.equal(camera.focalLength, 85);
      assert.equal(camera.fov, undefined, 'a focal length replaces the field of view');
    } else {
      assert.deepEqual(camera[field.id], SAMPLE_VALUES[field.id] ?? 12, field.id);
    }
    controller.undo();
    assert.deepEqual(controller.exportRecipe(), afterSetup, `${field.id} is one undo step`);
    if (field.id === 'focusDistance') {
      controller.undo();
    }
    assert.deepEqual(controller.exportRecipe(), before);
  }
});

test('the projection row converts the lens, and a sensor width keeps the field of view of the focal length', () => {
  const controller = makeController();
  const orthographicRow = propertyFieldsFor('camera').find(field => field.id === 'projection');
  controller.updateSceneCamera(orthographicRow.write(true, controller.describeSceneObject('camera').source, CONTEXT));
  assert.equal(controller.exportRecipe().camera.projection, 'orthographic');
  assert.ok(controller.exportRecipe().camera.orthoScale > 0);
  assert.equal(propertyIsVisible(propertyFieldsFor('camera').find(field => field.id === 'focalLength'), controller.exportRecipe().camera), false);
  controller.updateSceneCamera(orthographicRow.write(false, controller.describeSceneObject('camera').source, CONTEXT));
  assert.equal(controller.exportRecipe().camera.projection, 'perspective');

  const focalRow = propertyFieldsFor('camera').find(field => field.id === 'focalLength');
  const derived = focalRow.read(controller.describeSceneObject('camera').source, CONTEXT);
  assert.ok(Math.abs(derived - 36 / CONTEXT.aspect / (2 * Math.tan((45 * Math.PI) / 360))) < 1e-9, 'a field of view shows as the focal length it equals');
  const sensorRow = propertyFieldsFor('camera').find(field => field.id === 'sensorWidth');
  controller.updateSceneCamera(sensorRow.write(24, controller.describeSceneObject('camera').source, CONTEXT));
  const camera = controller.exportRecipe().camera;
  assert.equal(camera.sensorWidth, 24);
  assert.ok(Math.abs(camera.focalLength - derived) < 1e-9);
});

test('the depth of field switch writes the default or last f-stop and clears it with the focus distance', () => {
  const controller = makeController();
  const switchRow = propertyFieldsFor('camera').find(field => field.id === 'depthOfFieldOn');
  const source = () => controller.describeSceneObject('camera').source;
  assert.equal(switchRow.read(source(), CONTEXT), false, 'off while the recipe has no f-stop');
  controller.updateSceneCamera(switchRow.write(true, source(), CONTEXT));
  assert.equal(controller.exportRecipe().camera.fStop, 2.8, 'on writes the default f-stop');
  assert.equal(switchRow.read(source(), CONTEXT), true);
  controller.updateSceneCamera({ focusDistance: 4 });
  controller.updateSceneCamera(switchRow.write(false, source(), CONTEXT));
  assert.equal(controller.exportRecipe().camera.fStop, undefined);
  assert.equal(controller.exportRecipe().camera.focusDistance, undefined);
  controller.updateSceneCamera(switchRow.write(true, source(), { ...CONTEXT, lastValueOf: id => (id === 'fStop' ? 5.6 : undefined) }));
  assert.equal(controller.exportRecipe().camera.fStop, 5.6, 'on writes the last f-stop the panel showed');
});

test('the f-stop and focus distance rows stay on screen and lock while depth of field is off', () => {
  const controller = makeController();
  const rows = ['fStop', 'focusDistance'].map(id => propertyFieldsFor('camera').find(field => field.id === id));
  for (const row of rows) {
    assert.equal(propertyIsVisible(row, controller.describeSceneObject('camera').source), true, `${row.id} is visible`);
    assert.equal(propertyIsEnabled(row, controller.describeSceneObject('camera').source), false, `${row.id} is locked while off`);
  }
  controller.updateSceneCamera({ fStop: 2.8 });
  for (const row of rows) {
    assert.equal(propertyIsEnabled(row, controller.describeSceneObject('camera').source), true, `${row.id} is editable once on`);
  }
});

test('a choice shows its display label: known options keep their own spelling and others are capitalised', () => {
  assert.equal(choiceDisplayLabel('aces'), 'ACES');
  assert.equal(choiceDisplayLabel('agx'), 'AgX');
  assert.equal(choiceDisplayLabel('neutral'), 'Neutral');
  assert.equal(choiceDisplayLabel('standard'), 'Standard');
  assert.equal(choiceDisplayLabel('sky-clouds'), 'Sky clouds');
  assert.equal(choiceDisplayLabel('filmic'), 'Filmic');
});

test('clearing the f-stop removes it and its focus distance in one undo step', () => {
  const controller = makeController();
  controller.updateSceneCamera({ fStop: 2.8 });
  controller.updateSceneCamera({ focusDistance: 4 });
  const before = controller.exportRecipe();
  const fStopRow = propertyFieldsFor('camera').find(field => field.id === 'fStop');
  controller.updateSceneCamera(fStopRow.write(null, controller.describeSceneObject('camera').source, CONTEXT));
  assert.equal(controller.exportRecipe().camera.fStop, undefined);
  assert.equal(controller.exportRecipe().camera.focusDistance, undefined);
  controller.undo();
  assert.deepEqual(controller.exportRecipe(), before);
});

test('a far plane behind the near plane is refused and leaves the camera alone', () => {
  const controller = makeController();
  const before = controller.exportRecipe();
  assert.throws(() => controller.updateSceneCamera({ near: 2000 }), /near/);
  assert.deepEqual(controller.exportRecipe(), before);
  assert.throws(() => controller.updateSceneLight('point:0', { intensity: -1 }), /intensity/);
  assert.throws(() => controller.updateSceneLight('camera', { intensity: 1 }), /cannot be edited/);
  assert.throws(() => controller.updateSceneLight('point:0', 'bright'), /patch object/);
});

test('a drag of one slider is one undo step when the controller is told not to record each move', () => {
  const controller = makeController();
  const before = controller.exportRecipe();
  controller.beginUndoGroup();
  for (const intensity of [1, 2, 3, 4]) {
    controller.updateSceneLight('point:0', { intensity });
  }
  controller.endUndoGroup();
  assert.equal(controller.exportRecipe().environment.pointLights[0].intensity, 4);
  controller.undo();
  assert.deepEqual(controller.exportRecipe(), before);

  controller.updateSceneLight('point:0', { intensity: 9 }, { recordUndo: false });
  assert.equal(controller.canUndo, false, 'recordUndo false leaves the step to the caller');
});

test('fields a motion track drives are reported as driven and refuse a light edit', () => {
  const controller = makeController({
    motion: {
      duration: 2,
      loop: false,
      tracks: [
        { kind: 'light', id: 'point:0', property: 'intensity', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 1 }, { time: 2, value: 3 }] },
        { kind: 'sun', property: 'intensity', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 1 }, { time: 2, value: 2 }] },
        { kind: 'camera', property: 'fov', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 40 }, { time: 2, value: 60 }] },
      ],
    },
  });
  const drivenIds = kind => propertyFieldsFor(kind)
    .filter(field => controller.describeSceneObject(kind === 'camera' || kind === 'sun' ? kind : `${kind}:0`).drivenProperties.has(motionPropertyOf(field)))
    .map(field => field.id);
  assert.deepEqual(drivenIds('point'), ['intensity']);
  assert.deepEqual(drivenIds('sun'), ['keyIntensity']);
  assert.deepEqual(drivenIds('camera'), ['fov', 'eye', 'target']);
  assert.deepEqual(drivenIds('spot'), []);
  assert.throws(() => controller.updateSceneLight('point:0', { intensity: 5 }), /point:0 light intensity is animated/);
  controller.updateSceneLight('point:0', { radius: 0.3 });
  assert.equal(controller.exportRecipe().environment.pointLights[0].radius, 0.3, 'a field the track leaves alone still edits');
});

test('an outside change to the recipe shows in what a row reads', () => {
  const controller = makeController();
  const intensityRow = propertyFieldsFor('point').find(field => field.id === 'intensity');
  assert.equal(intensityRow.read(controller.describeSceneObject('point:0').source, CONTEXT), 2.5);
  const outsideRecipe = controller.exportRecipe();
  outsideRecipe.environment.pointLights[0].intensity = 11;
  outsideRecipe.camera.fStop = 5;
  controller.loadRecipe(outsideRecipe);
  assert.equal(intensityRow.read(controller.describeSceneObject('point:0').source, CONTEXT), 11);
  assert.equal(propertyFieldsFor('camera').find(field => field.id === 'fStop').read(controller.describeSceneObject('camera').source, CONTEXT), 5);
});

const fieldOf = (kind, id) => propertyFieldsFor(kind).find(field => field.id === id);

test('numbers show three decimals at most with trailing zeros trimmed', () => {
  assert.equal(formatPropertyNumber(46.3241), '46.324');
  assert.equal(formatPropertyNumber(0.4), '0.4');
  assert.equal(formatPropertyNumber(0.006), '0.006');
  assert.equal(formatPropertyNumber(2.9), '2.9');
  assert.equal(formatPropertyNumber(100), '100');
  assert.equal(formatPropertyNumber(-0.0001), '0');
  assert.equal(formatPropertyNumber(Number.NaN), '');
});

test('a radian field shows and edits in degrees and writes the recipe back in radians', () => {
  for (const [kind, id] of [['world', 'environmentRotation'], ['sun', 'sunAngularRadius']]) {
    const field = fieldOf(kind, id);
    assert.equal(field.unit, '°', id);
    const stored = 0.5;
    const shown = propertyDisplayValue(field, stored);
    assert.ok(Math.abs(shown - (stored * 180) / Math.PI) < 1e-12, id);
    assert.ok(Math.abs(propertyStoredValue(field, shown) - stored) < 1e-12, `${id} round trip`);
    assert.ok(Math.abs(propertyStoredValue(field, 90) - Math.PI / 2) < 1e-12, `${id} 90 degrees is a quarter turn`);
  }
  assert.equal(propertyValueText(fieldOf('sun', 'sunAngularRadius'), Math.PI / 360), '0.5');
  assert.equal(propertyValueText(fieldOf('world', 'environmentRotation'), 2.9), '166.158');
  assert.deepEqual(propertyDisplayRange(fieldOf('world', 'environmentRotation')).step, 1);
});

test('a row without a scale shows and stores the same number', () => {
  const field = fieldOf('camera', 'focalLength');
  assert.equal(propertyDisplayValue(field, 35), 35);
  assert.equal(propertyStoredValue(field, 35), 35);
  assert.deepEqual(propertyDisplayRange(field), { min: field.min, max: field.max, step: field.step });
});

test('units sit in the row, not in its label, and each length, angle and lens row names one', () => {
  const expectedUnits = {
    'camera:focalLength': 'mm', 'camera:sensorWidth': 'mm', 'camera:fov': '°', 'camera:near': 'm', 'camera:far': 'm', 'camera:focusDistance': 'm',
    'sun:sunAngularRadius': '°', 'world:environmentRotation': '°', 'spot:angle': '°', 'point:radius': 'm', 'point:range': 'm', 'area:width': 'm',
    'shadow:extent': 'm', 'shadow:distance': 'm', 'shadow:near': 'm', 'shadow:far': 'm',
  };
  for (const [key, unit] of Object.entries(expectedUnits)) {
    const [kind, id] = key.split(':');
    assert.equal(fieldOf(kind, id).unit, unit, key);
  }
  for (const field of PROPERTY_FIELDS) {
    assert.ok(!/(?:mm|°)$/u.test(field.label), `${field.id} label "${field.label}" carries no unit`);
  }
});

test('a short label keeps a full name for a screen reader, and the full names are unique', () => {
  assert.equal(fieldOf('sun', 'keyIntensity').label, 'Strength');
  assert.equal(propertyNameOf(fieldOf('sun', 'keyIntensity')), 'Sun strength');
  assert.equal(propertyNameOf(fieldOf('world', 'fogDensity')), 'Fog density');
  assert.equal(fieldOf('world', 'fogDensity').label, 'Density');
  const names = PROPERTY_FIELDS.map(field => propertyNameOf(field));
  assert.equal(new Set(names).size, names.length, 'no two rows share a name, so a label finds one control');
});

test('the rows the brief names carry the short labels', () => {
  const directLabelsOf = (kind, section) => propertySectionsFor(kind).find(candidate => candidate.id === section).fields.filter(field => !field.subgroup).map(field => field.label);
  assert.deepEqual(directLabelsOf('sun', 'sun'), ['Direction', 'Strength', 'Color', 'Size']);
  assert.deepEqual(directLabelsOf('world', 'world').slice(0, 5), ['HDRI', 'Reflection HDRI', 'Sun from HDRI', 'Show sky', 'Ground']);
  assert.deepEqual(directLabelsOf('world', 'atmosphere'), ['Density', 'Color', 'Volume density', 'Volume color', 'Anisotropy', 'Steps', 'Noise amount', 'Noise scale', 'Volume distance']);
});

test('node ID lists and custom IES profile parsers round-trip cleanly and refuse malformed inputs', () => {
  assert.deepEqual(parseNodeIdList('box, sphere, box'), ['box', 'sphere']);
  assert.equal(parseNodeIdList('  '), undefined);
  assert.equal(parseNodeIdList(null), undefined);
  assert.equal(formatNodeIdList(['box', 'sphere']), 'box, sphere');
  assert.equal(formatNodeIdList([]), '');
  assert.equal(formatNodeIdList(undefined), '');
  const parsed = parseCustomIesProfile('0:1, 45:0.5, 90:0');
  assert.deepEqual(parsed, { angles: [0, 45, 90], candela: [1, 0.5, 0] });
  assert.equal(formatCustomIesProfile(parsed), '0:1, 45:0.5, 90:0');
  assert.equal(formatCustomIesProfile('downlight'), '');
  assert.throws(() => parseCustomIesProfile('bad-entry'), /angle:candela/);
  assert.throws(() => parseCustomIesProfile('0:1:2'), /angle:candela/);
});

test('new IES, Physical Sky, Sky Clouds, Wetness, Rain, and ambient/fill rows cover all toggle, clear, and preparation branches', () => {
  const iesRow = fieldOf('spot', 'ies');
  const iesCustomRow = fieldOf('spot', 'iesCustom');
  assert.equal(iesRow.read({}), null);
  assert.equal(iesRow.read({ ies: 'downlight' }), 'downlight');
  assert.equal(iesRow.read({ ies: { angles: [0, 90], candela: [1, 0] } }), '__custom__');
  assert.deepEqual(iesRow.write(null), { ies: undefined });
  assert.deepEqual(iesRow.write('__custom__').ies.angles, [0, 45, 90]);
  assert.ok(iesRow.preparation('downlight'));
  assert.equal(iesRow.preparation(null), null);
  assert.equal(propertyIsVisible(iesCustomRow, {}), false);
  assert.equal(propertyIsVisible(iesCustomRow, { ies: { angles: [0, 90], candela: [1, 0] } }), true);

  const skyEnabled = fieldOf('world', 'sky.enabled');
  const skyPreset = fieldOf('world', 'sky.preset');
  const skyClock = fieldOf('world', 'sky.clockTime');
  const cloudsEnabled = fieldOf('world', 'sky.clouds.enabled');
  const puddlesEnabled = fieldOf('world', 'puddles.enabled');
  const puddlesFrom = fieldOf('world', 'puddles.from');
  const rainEnabled = fieldOf('world', 'rain.enabled');
  const keyFromHdri = fieldOf('world', 'keyFromHdri');
  const fillColor = fieldOf('world', 'fillColor');
  const ambientColor = fieldOf('world', 'ambientColor');
  const ambientMix = fieldOf('world', 'ambientMix');

  assert.deepEqual(skyEnabled.write(false), { sky: null });
  assert.ok(skyEnabled.preparation(true));
  assert.equal(skyEnabled.preparation(false), null);
  assert.equal(skyPreset.read({}), null);
  assert.equal(skyPreset.read({ sky: { type: 'physical', sunElevation: 45, sunRotation: 0 } }), null);
  assert.equal(skyPreset.read({ sky: { type: 'physical', sunElevation: 4, sunRotation: 250 } }), 'golden-hour');
  assert.deepEqual(skyPreset.write(null), { sky: { type: 'physical' } });
  assert.ok(skyPreset.preparation('sunset'));
  assert.equal(skyPreset.preparation(null), null);
  assert.equal(skyClock.read({}), null);
  assert.equal(skyClock.write(null, {}).sky.sunElevation, 45);
  assert.equal(cloudsEnabled.write(false, { sky: { type: 'physical', clouds: { type: 'cumulus' } } }).sky.clouds, null);
  assert.ok(cloudsEnabled.preparation(true));
  assert.equal(cloudsEnabled.preparation(false), null);
  assert.deepEqual(puddlesEnabled.write(false), { puddles: null });
  assert.ok(puddlesFrom.preparation('cavity'));
  assert.equal(puddlesFrom.preparation('height'), null);
  assert.deepEqual(rainEnabled.write(false), { rain: null });
  assert.ok(rainEnabled.preparation(true));
  assert.equal(rainEnabled.preparation(false), null);
  assert.equal(propertyIsEnabled(keyFromHdri, {}), false);
  assert.equal(propertyIsEnabled(keyFromHdri, { hdri: 'sky-clouds' }), true);
  assert.deepEqual(fillColor.read({ fillColor: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]] }), [0.1, 0.2, 0.3]);
  assert.deepEqual(ambientColor.read({ ambientColor: { sky: [0.2, 0.3, 0.4], ground: [0.1, 0.1, 0.1] } }), [0.2, 0.3, 0.4]);
  assert.deepEqual(ambientMix.write(0.3, { ambientColor: [0.1, 0.1, 0.1] }), { ambientMix: 0.3 });
});

test('an HDRI shows its catalog name, else Custom and the first eight characters of its id', () => {
  const id = 'c18aa403' + 'e'.repeat(56);
  assert.equal(hdriChoiceLabel(id), 'Custom c18aa403');
  assert.equal(hdriChoiceLabel(id, { [id]: 'Harbour dusk' }), 'Harbour dusk');
  assert.equal(hdriChoiceLabel(id, { other: 'Harbour dusk' }), 'Custom c18aa403');
});

test('the focal length follows the output frame, so every editor layout reads the same lens (#4018)', () => {
  const controller = makeController();
  const focalRow = propertyFieldsFor('camera').find(field => field.id === 'focalLength');
  const source = controller.describeSceneObject('camera').source;
  const layoutContext = { aspect: outputAspectOf({ width: 1920, height: 1080 }) };
  const sameOutputContext = { aspect: outputAspectOf({ width: 1920, height: 1080 }) };
  assert.equal(focalRow.read(source, layoutContext), focalRow.read(source, sameOutputContext));
  assert.equal(outputAspectOf(undefined), 1920 / 1080, 'no output set falls back to the default output shape');
  assert.equal(outputAspectOf({ width: 1000, height: 500 }), 2);
  assert.equal(outputAspectOf({ width: 100, height: 0 }), 1920 / 1080, 'a zero height falls back instead of reading infinity');
  assert.equal(focalRow.read(source, { aspect: 0 }), focalRow.read(source, { aspect: 1920 / 1080 }), 'a zero aspect reads as the default output shape');
  assert.equal(focalRow.read(source, { aspect: Number.NaN }), focalRow.read(source, { aspect: 1920 / 1080 }));
});

test('a typed focal length gives the same field of view in the output frame and reads back unchanged (#4018)', () => {
  const controller = makeController();
  const focalRow = propertyFieldsFor('camera').find(field => field.id === 'focalLength');
  const context = { aspect: outputAspectOf({ width: 1920, height: 1080 }) };
  controller.updateSceneCamera(focalRow.write(50, controller.describeSceneObject('camera').source, context));
  const camera = controller.exportRecipe().camera;
  assert.equal(focalRow.read(camera, context), 50);
  const fovRow = propertyFieldsFor('camera').find(field => field.id === 'fov');
  assert.equal(fovRow.read(camera, context), Math.round(cameraFieldOfView(camera, 1920 / 1080)));
  assert.equal(fovRow.read(camera, { aspect: 0 }), fovRow.read(camera, context));
});

function makeDomElement(documentReference, tag, options = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (options.className) element.className = options.className;
  if (options.type) element.type = options.type;
  if (options.value !== undefined) element.value = options.value;
  if (options.min !== undefined) element.min = options.min;
  if (options.max !== undefined) element.max = options.max;
  if (options.step !== undefined) element.step = options.step;
  if (options.placeholder !== undefined) element.placeholder = options.placeholder;
  if (options.textContent !== undefined) element.textContent = options.textContent;
  if (options.title !== undefined) element.title = options.title;
  if (options.hidden !== undefined) element.hidden = options.hidden;
  if (options.dataset) Object.assign(element.dataset, options.dataset);
  for (const [key, value] of Object.entries(options.attributes ?? {})) {
    element.setAttribute(key, value);
  }
  element.append(...children);
  return element;
}

function makeDomIcon(documentReference, name) {
  const icon = documentReference.createElement('svg');
  icon.dataset.icon = name;
  icon.dataset.path = STUDIO_ICON_PATHS[name] ?? '';
  return icon;
}

function makeDomVectorRow(documentReference) {
  const container = makeDomElement(documentReference, 'div', { className: 'crucible-studio-field' });
  return { container, inputs: [], setValues() {}, setMixed() {}, setDisabled() {} };
}

function makeDomSunPad(documentReference) {
  return { element: makeDomElement(documentReference, 'div', { className: 'crucible-studio-sunpad' }), setAngles() {}, setDisabled() {} };
}

function shownNumber(panel, label) {
  const input = panel.element.descendants().find(element => element.getAttribute?.('aria-label') === label);
  assert.ok(input, `The camera panel shows a "${label}" control`);
  return Number(input.value);
}

test('the camera panel reads its lens from the scene output, not from the window (#4018)', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const recipe = makeRecipe();
  recipe.camera = { eye: [0, 2, 10], target: [0, 0, 0], fov: 50 };
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 400, viewportHeight: 900 });
  const panel = createPropertyPanel({
    documentReference: dom.document,
    controller,
    announce: () => {},
    builders: { createElement: makeDomElement, createIcon: makeDomIcon, createVectorRow: makeDomVectorRow, createSunPad: makeDomSunPad },
    resolveKey: () => 'camera',
    groups: { isOpen: (key, fallback) => fallback, setOpen: () => {} },
  });
  const focalRow = propertyFieldsFor('camera').find(field => field.id === 'focalLength');
  const fovRow = propertyFieldsFor('camera').find(field => field.id === 'fov');
  const source = controller.describeSceneObject('camera').source;
  const expectedFor = aspect => ({
    focalLength: Number(formatPropertyNumber(propertyDisplayValue(focalRow, focalRow.read(source, { aspect })))),
    fov: fovRow.read(source, { aspect }),
  });
  const wideFrame = expectedFor(1920 / 1080);
  const portraitWindow = expectedFor(400 / 900);
  assert.notEqual(wideFrame.focalLength, portraitWindow.focalLength, 'the two shapes give different lenses, so this test can tell them apart');

  panel.sync();
  assert.equal(shownNumber(panel, 'Focal length mm'), wideFrame.focalLength);
  assert.equal(shownNumber(panel, 'Field of view'), wideFrame.fov);

  controller.setViewportSize(1600, 300);
  panel.sync();
  assert.equal(shownNumber(panel, 'Focal length mm'), wideFrame.focalLength, 'resizing the window leaves the lens alone');
  assert.equal(shownNumber(panel, 'Field of view'), wideFrame.fov);

  controller.updateSceneOutput({ width: 1000, height: 1000 });
  panel.sync();
  const squareFrame = expectedFor(1);
  assert.equal(shownNumber(panel, 'Focal length mm'), squareFrame.focalLength, 'a square output frame changes the lens');
  assert.notEqual(squareFrame.focalLength, wideFrame.focalLength);
});
