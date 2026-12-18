import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFilmTimeline, sampleFilmTimeline, filmTimelineHasOverlays } from '../src/film-timeline.js';
import { evaluateOverlayLayers, auditOverlayLayout, paintOverlayFrame } from '../src/canvas2d-overlay.js';
import { isFinding } from '../src/finding-contract.js';
import { unknownCalloutTargets, calloutTargetCentre } from '../src/film-overlays.js';
import { mat4 } from 'gl-matrix';
import { filmTimelineComposites } from '../src/film-timeline.js';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import { projectWithViewProjection } from '../src/canvas2d-overlay.js';
import { validateCruVideo } from '../src/cru-v2-video.js';

const RECIPE = {};

function timelineWith(overlays, shotExtras = {}) {
  return { shots: [{ name: 'a', duration: 2, overlays, ...shotExtras }, { name: 'b', duration: 1 }] };
}

function normalizeOverlays(overlays) {
  return normalizeFilmTimeline(timelineWith(overlays), RECIPE).shots[0].overlays;
}

test('a timeline without overlays normalizes and samples as before', () => {
  const timeline = normalizeFilmTimeline({ shots: [{ name: 'a', duration: 1 }, { name: 'b', duration: 1, dip: 0.5 }] }, RECIPE);
  assert.equal(Object.hasOwn(timeline.shots[0], 'overlays'), false);
  assert.equal(filmTimelineHasOverlays(timeline), false);
  assert.equal(Object.hasOwn(sampleFilmTimeline(timeline, RECIPE, 0.5), 'overlays'), false);
  const empty = normalizeFilmTimeline({ shots: [{ name: 'a', duration: 1, overlays: [] }] }, RECIPE);
  assert.equal(Object.hasOwn(empty.shots[0], 'overlays'), false);
});

test('overlays normalize to explicit canonical fields, and Vietnamese text passes through unchanged', () => {
  const text = 'Dựng cảnh 3D bằng chữ';
  const [title] = normalizeOverlays([{ type: 'title', text: 'Crucible', subtitle: text, style: { color: [1, 1, 1], size: 0.1 } }]);
  assert.equal(title.subtitle, text);
  assert.equal(title.start, 0);
  assert.equal(title.duration, 2);
  assert.equal(title.style.color, '#ffffff');
  const again = normalizeFilmTimeline(timelineWith([title]), RECIPE).shots[0].overlays;
  assert.deepEqual(again, [title]);
});

test('overlay schema rejects bad entries with a message that names the fix', () => {
  const cases = [
    [[{ type: 'frame2d', text: 'x' }], /no media input path/],
    [[{ type: 'title', text: 'x', bogus: 1 }], /unsupported field "bogus"/],
    [[{ type: 'title', text: '' }], /1 to 200/],
    [[{ type: 'caption', text: 'x', start: 5 }], /start/],
    [[{ type: 'caption', text: 'x', style: { weight: 'heavy' } }], /regular, bold/],
    [[{ type: 'caption', text: 'x', style: { size: 0.9 } }], /fraction of the frame height/],
    [[{ type: 'caption', text: 'x', placement: 'top', position: [0.5, 0.5] }], /both placement and position/],
    [[{ type: 'caption', text: 'x', subtitle: 'y' }], /only a title/],
    [[{ type: 'callout', text: 'x' }], /needs a target/],
    [[{ type: 'callout', text: 'x', target: [1, 2] }], /node id string or a world point/],
    [[{ type: 'callout', text: 'x', target: 'n', placement: 'top' }], /beside its target/],
    [[{ type: 'title', text: 'x', target: 'n' }], /only a callout/],
    [[{ type: 'title', text: 'x', fadeIn: 1.5, fadeOut: 1, duration: 2 }], /do not fit/],
    [[{ type: 'title', text: 'a\nb' }], /control character/],
  ];
  for (const [overlays, message] of cases) assert.throws(() => normalizeOverlays(overlays), message, JSON.stringify(overlays));
});

test('overlay bounds: 8 overlays and 200 characters pass, 9 and 201 fail', () => {
  const eight = Array.from({ length: 8 }, (_, index) => ({ type: 'caption', text: `c${index}` }));
  assert.equal(normalizeOverlays(eight).length, 8);
  assert.throws(() => normalizeOverlays([...eight, { type: 'caption', text: 'nine' }]), /9 overlays; the most is 8/);
  assert.equal(normalizeOverlays([{ type: 'caption', text: 'ế'.repeat(200) }]).length, 1);
  assert.throws(() => normalizeOverlays([{ type: 'caption', text: 'ế'.repeat(201) }]), /201 characters/);
});

test('the sampler returns active overlays with fade opacity and none outside the window', () => {
  const timeline = normalizeFilmTimeline(timelineWith([{ type: 'title', text: 'Hi', start: 0.5, duration: 1, fadeIn: 0.4, fadeOut: 0.4 }]), RECIPE);
  const at = time => sampleFilmTimeline(timeline, RECIPE, time).overlays;
  assert.equal(at(0.25), undefined);
  assert.equal(at(0.5)[0].opacity, 0);
  assert.ok(at(0.7)[0].opacity > 0 && at(0.7)[0].opacity < 1);
  assert.equal(at(1.0)[0].opacity, 1);
  assert.ok(at(1.4)[0].opacity < 1);
  assert.equal(at(1.6), undefined);
  assert.equal(at(2.5), undefined);
});

test('a whole-shot overlay stays on for the last instant of the timeline', () => {
  const timeline = normalizeFilmTimeline({ shots: [{ name: 'a', duration: 1, overlays: [{ type: 'caption', text: 'End' }] }] }, RECIPE);
  assert.equal(sampleFilmTimeline(timeline, RECIPE, 1).overlays[0].opacity, 1);
});

test('callout targets are checked against the scene nodes', () => {
  const timeline = normalizeFilmTimeline(timelineWith([{ type: 'callout', text: 'Hub', target: 'hub' }, { type: 'callout', text: 'P', target: [0, 1, 2] }]), RECIPE);
  assert.deepEqual(unknownCalloutTargets(timeline.shots, ['rim']), [{ shot: 'a', overlay: 'callout-0', target: 'hub' }]);
  assert.deepEqual(unknownCalloutTargets(timeline.shots, ['hub']), []);
});

test('sampled overlays lay out, paint and audit in the finding contract shape', () => {
  const timeline = normalizeFilmTimeline(timelineWith([
    { type: 'title', text: 'Crucible', subtitle: 'Dựng cảnh 3D bằng chữ' },
    { type: 'caption', text: 'Bottom caption', style: { size: 0.02 } },
    { type: 'callout', text: 'Hub', target: [0, 0, 0] },
  ]), RECIPE);
  const sample = sampleFilmTimeline(timeline, RECIPE, 1);
  const camera = { eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  const layers = evaluateOverlayLayers({ overlays: sample.overlays }, 1, { width: 640, height: 360, camera });
  assert.equal(layers.length, 3);
  const painted = [];
  const context = new Proxy({}, { get: (_, name) => (name === 'measureText' ? text => ({ width: text.length * 8 }) : () => painted.push(name)), set: () => true });
  paintOverlayFrame(context, layers, { width: 640, height: 360 });
  assert.ok(painted.includes('fillText'));
  const audit = auditOverlayLayout(layers, { width: 640, height: 360 });
  const tooSmall = audit.findings.find(finding => finding.id === 'text-too-small');
  assert.ok(tooSmall);
  assert.ok(audit.findings.every(isFinding));
  const outside = auditOverlayLayout(evaluateOverlayLayers({ overlays: [{ ...sample.overlays[0], position: [0.99, 0.5] }] }, 1, { width: 640, height: 360 }), { width: 640, height: 360 });
  assert.equal(outside.findings.find(finding => finding.id === 'text-out-of-frame').severity, 'error');
});

test('a callout behind the camera is hidden', () => {
  const layer = { id: 'c', type: 'callout', text: 'x', target: [0, 0, 20], opacity: 1, start: 0, duration: 1, fadeIn: 0, fadeOut: 0, style: {} };
  const camera = { eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  assert.equal(evaluateOverlayLayers({ overlays: [layer] }, 0, { width: 640, height: 360, camera }).length, 0);
  assert.equal(evaluateOverlayLayers({ overlays: [layer] }, 0, { width: 640, height: 360, projectTarget: () => ({ x: 100, y: 100, inFront: true }) }).length, 1);
});

const JOB_RECIPE = { format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'hub' }], camera: { eye: [0, 1, 6], target: [0, 0, 0], fov: 40 } };

function jobRecipe(overlays) {
  return { ...JOB_RECIPE, timeline: normalizeFilmTimeline(timelineWith(overlays), JOB_RECIPE) };
}

test('render jobs refuse overlays with passes, transparent, mattes, multilayer, png16 and exr, and say how to fix it', () => {
  const recipe = jobRecipe([{ type: 'caption', text: 'Hello' }]);
  for (const [input, message] of [
    [{ kind: 'stills', passes: ['depth'] }, /render passes.*remove the overlays/],
    [{ kind: 'stills', transparent: true }, /transparent output/],
    [{ kind: 'stills', mattes: ['hub'] }, /mattes/],
    [{ kind: 'stills', multilayer: true }, /multilayer/],
    [{ kind: 'stills', format: 'png16' }, /png16/],
    [{ kind: 'stills', format: 'exr' }, /exr/],
  ]) {
    assert.throws(() => normalizeJobSettings({ width: 160, height: 90, timeline: { start: 0 }, ...input }, [], recipe), message, JSON.stringify(input));
  }
  assert.doesNotThrow(() => normalizeJobSettings({ kind: 'video', width: 160, height: 90, timeline: { start: 0 } }, [], recipe));
  assert.doesNotThrow(() => normalizeJobSettings({ kind: 'stills', width: 160, height: 90, timeline: { start: 0 } }, [], recipe));
});

test('a callout on a node the scene lacks is refused by the job, a world point or a real node passes', () => {
  const settings = overlays => normalizeJobSettings({ kind: 'image', width: 160, height: 90, timeline: { start: 0 } }, [], jobRecipe(overlays));
  assert.throws(() => settings([{ type: 'callout', text: 'Hub', target: 'ghost' }]), /ghost.*scene does not have.*scene_inspect/);
  assert.doesNotThrow(() => settings([{ type: 'callout', text: 'Hub', target: 'hub' }, { type: 'callout', text: 'P', target: [0, 1, 0] }]));
});

test('overlays do not change what a timeline asks of the page compositor', () => {
  const plain = normalizeFilmTimeline(timelineWith(undefined), RECIPE);
  const overlaid = normalizeFilmTimeline(timelineWith([{ type: 'title', text: 'x' }]), RECIPE);
  assert.deepEqual(filmTimelineComposites(overlaid), filmTimelineComposites(plain));
});

test('a world point projects with the view-projection matrix and hides behind the camera', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  assert.deepEqual(projectWithViewProjection(identity, [0, 0, 0], 640, 360), { x: 320, y: 180, inFront: true });
  const topRight = projectWithViewProjection(identity, [1, 1, 0], 640, 360);
  assert.deepEqual([topRight.x, topRight.y], [640, 0]);
  const behind = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0];
  assert.equal(projectWithViewProjection(behind, [0, 0, 0], 640, 360).inFront, false);
});

test('Studio recipes never fail on their overlays, while the shared timeline still refuses the same overlay with a clear message', () => {
  const recipe = overlays => ({
    format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'chassis' }], camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 42 },
    timeline: { fps: 30, shots: [{ name: 'one', duration: 2, mode: '3d', overlays }] },
  });
  const legacy = [
    { id: 't1', type: 'title', text: 'Intro', start: 0, end: 9, x: 0.5, y: 0.2 },
    { id: 'pin', type: 'callout', point3d: [0, 0.4, 0], text: 'Inlet', color: '#6aa9ff', start: 1, end: 3, anchor: 'top-left', style: 'glass' },
    { id: 'phone', type: 'frame2d', text: 'x' },
  ];
  assert.equal(validateCruVideo(recipe(legacy)).ok, true);
  const unknownField = [{ type: 'title', text: 'x', bogus: 1 }];
  assert.equal(validateCruVideo(recipe(unknownField)).ok, true);
  assert.throws(() => normalizeFilmTimeline({ shots: [{ name: 'one', duration: 2, overlays: unknownField }] }, RECIPE), /unsupported field/);
});

test('an orthographic callout target behind the camera is hidden by depth, not only by w', () => {
  const view = mat4.lookAt(mat4.create(), [0, 0, 4], [0, 0, 0], [0, 1, 0]);
  const viewProjection = mat4.multiply(mat4.create(), mat4.ortho(mat4.create(), -4, 4, -2, 2, 0.1, 100), view);
  assert.equal(projectWithViewProjection(viewProjection, [0, 0, 0], 640, 360).inFront, true);
  assert.equal(projectWithViewProjection(viewProjection, [0, 0, 20], 640, 360).inFront, false);
});

test('a word wider than the box is broken by characters and every line fits', () => {
  const measureText = text => text.length * 10;
  const layer = { id: 't', type: 'title', text: 'x'.repeat(200), opacity: 1, start: 0, duration: 1, fadeIn: 0, fadeOut: 0, style: {} };
  const [item] = evaluateOverlayLayers({ overlays: [layer] }, 0, { width: 640, height: 360, measureText });
  assert.ok(item.blocks[0].lines.length > 1);
  assert.equal(item.blocks[0].lines.join(''), 'x'.repeat(200));
  const budget = item.box.width - item.paddingX * 2;
  assert.ok(item.blocks[0].lines.every(line => measureText(line) <= budget));
  const callout = { ...layer, type: 'callout', target: [0, 0, 0] };
  const [pin] = evaluateOverlayLayers({ overlays: [callout] }, 0, { width: 640, height: 360, measureText, projectTarget: () => ({ x: 300, y: 200, inFront: true }) });
  assert.ok(pin.blocks[0].lines.every(line => measureText(line) <= pin.box.width - pin.paddingX * 2));
});

test('the readability check ignores the subtitle size of a title with no subtitle', () => {
  const options = { width: 640, height: 360 };
  const plain = evaluateOverlayLayers({ overlays: [{ id: 'a', type: 'title', text: 'Hello', start: 0, end: 5 }] }, 1, options);
  assert.equal(auditOverlayLayout(plain, options).findings.some(finding => finding.id === 'text-too-small'), false);
  const withSubtitle = evaluateOverlayLayers({ overlays: [{ id: 'a', type: 'title', text: 'Hello', subtitle: 'Small', start: 0, end: 5 }] }, 1, options);
  assert.equal(auditOverlayLayout(withSubtitle, options).findings.some(finding => finding.id === 'text-too-small'), true);
});

test('an overlay with no duration that starts a hair before the shot end normalizes again', () => {
  const once = normalizeFilmTimeline({ shots: [{ name: 'a', duration: 0.3, overlays: [{ type: 'caption', text: 'x', start: 0.25 }] }] }, RECIPE);
  assert.ok(once.shots[0].overlays[0].duration >= 0.05);
  assert.doesNotThrow(() => normalizeFilmTimeline(once, RECIPE));
});

test('older Studio overlays with line breaks, empty or long subtitles and late starts still validate', () => {
  const recipe = overlays => ({
    format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'chassis' }], camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 42 },
    timeline: { fps: 30, shots: [{ name: 'one', duration: 2, mode: '3d', overlays }] },
  });
  const cases = [
    { type: 'title', text: 'First\nSecond\tthird', end: 2 },
    { type: 'title', text: 'Intro', subtitle: '', end: 2 },
    { type: 'title', text: 'Intro', subtitle: 'y'.repeat(300), end: 2 },
    { type: 'title', text: 'Late', start: 1.99, end: 3 },
    { type: 'title', text: 'After the shot', start: 5, end: 9 },
    { type: 'callout', text: 'Far', point3d: [1e9, 0, 0], end: 2 },
  ];
  for (const overlay of cases) assert.equal(validateCruVideo(recipe([overlay])).ok, true, JSON.stringify(overlay).slice(0, 80));
});

test('a callout on a group aims at the combined bounds of its visible mesh parts', () => {
  const nodes = [{ id: 'group' }, { id: 'a', parent: 'group' }, { id: 'inner', parent: 'group' }, { id: 'b', parent: 'inner' }, { id: 'other' }];
  const parts = [
    { name: 'a', min: [0, 0, 0], max: [2, 2, 2] },
    { name: 'b', min: [4, 0, 0], max: [6, 2, 2] },
    { name: 'other', min: [100, 100, 100], max: [102, 102, 102] },
  ];
  assert.deepEqual(calloutTargetCentre('group', nodes, parts), [3, 1, 1]);
  assert.deepEqual(calloutTargetCentre('group', nodes, parts.slice(1, 2)), [5, 1, 1]);
  assert.equal(calloutTargetCentre('group', nodes, [parts[2]]), null);
  assert.equal(calloutTargetCentre('inner', nodes, []), null);
});

test('a callout on a mesh node also covers the mesh children below it, such as a decal sign', () => {
  const nodes = [{ id: 'panel' }, { id: 'sign', parent: 'panel' }];
  const parts = [{ name: 'panel', min: [0, 0, 0], max: [2, 2, 2] }, { name: 'sign', min: [2, 0, 0], max: [4, 2, 2] }];
  assert.deepEqual(calloutTargetCentre('panel', nodes, parts), [2, 1, 1]);
  assert.deepEqual(calloutTargetCentre('panel', [], parts), [1, 1, 1]);
});
