// Studio's motion trail: a View menu toggle that draws, in the Animate workspace, the path the selected part travels,
// a tick on each translation key and a larger marker where the part is now. It is a viewport aid: it never enters the
// recipe, the history, a render or an export. The trail is rebuilt only when the scene, the selection or the duration
// changes; the marker and the projection follow the camera and the playhead.
import { motionTrailPoints, trailPointAtTime } from './studio-motion-trail.js';
import { registerStudioInstanceHook, registerStudioMenuEntry, registerStudioStyle } from './studio-registry.js';

const SETTINGS_KEY = 'crucible-studio-motion-trail';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const TICK_RADIUS_PIXELS = 3;
const MARKER_RADIUS_PIXELS = 5.5;

/** Whether the trail is on, kept in `storage` (a Storage, or null for none). Off until a person turns it on. */
export function createMotionTrailSettings(storage) {
  const listeners = new Set();
  let on = false;
  try {
    on = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'false') === true;
  } catch {
    on = false;
  }
  return {
    get: () => on,
    set(value) {
      if (typeof value !== 'boolean') throw new TypeError('The motion trail takes true or false.');
      on = value;
      try {
        storage?.setItem(SETTINGS_KEY, JSON.stringify(on));
      } catch {
        // A browser that refuses storage still shows the trail for this visit.
      }
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function browserStorageOrNull() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

let sharedSettings = null;
/** The setting every Studio window of this page shares. */
export function motionTrailSettings() {
  sharedSettings ??= createMotionTrailSettings(browserStorageOrNull());
  return sharedSettings;
}

registerStudioStyle(`
.crucible-studio-motion-trail {
  position: absolute;
  inset: 0;
  z-index: 3;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-motion-trail-edge { fill: none; stroke: var(--studio-trace-edge); stroke-width: 3.5; stroke-linejoin: round; stroke-linecap: round; }
.crucible-studio-motion-trail-line { fill: none; stroke: var(--studio-trace); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
.crucible-studio-motion-trail-key { fill: var(--studio-trace); stroke: var(--studio-trace-edge); stroke-width: 1.5; }
.crucible-studio-motion-trail-now { fill: var(--studio-accent); stroke: var(--studio-panel); stroke-width: 2; }
`);

registerStudioMenuEntry({
  menu: 'view',
  kind: 'toggle',
  label: 'Motion trail',
  icon: 'translate',
  order: 250,
  lockInShot: true,
  isOn: () => motionTrailSettings().get(),
  onChoose: context => {
    const next = !motionTrailSettings().get();
    motionTrailSettings().set(next);
    context.announce(`Motion trail ${next ? 'shown in the Animate workspace' : 'hidden'}`, undefined, 'info', { quiet: true });
  },
});

function pathOf(projected) {
  let data = '';
  let drawing = false;
  for (const point of projected) {
    if (!point.visible) {
      drawing = false;
      continue;
    }
    data += `${drawing ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
    drawing = true;
  }
  return data;
}

function createTrailView(context, settings) {
  const { controller, root } = context;
  const documentReference = root.ownerDocument;
  const view = documentReference.defaultView;
  const svg = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('class', 'crucible-studio-motion-trail');
  svg.setAttribute('aria-hidden', 'true');
  svg.toggleAttribute('hidden', true);
  root.querySelector('.crucible-studio-viewport')?.append(svg);
  const shape = (name, attributes) => {
    const element = documentReference.createElementNS(SVG_NAMESPACE, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  };
  let trail = null;
  let trailKey = '';
  let drawnKey = '';
  let frameId = 0;
  let disposed = false;

  const wanted = () => settings.get() && root.dataset.workspace === 'animate' && Boolean(controller.selectedNodeId);

  function trailFor(nodeId) {
    // Every edit of the motion, its keys or its duration moves the scene revision, so the recipe is read only after one.
    const key = `${nodeId}|${controller.scene.revision}`;
    if (key === trailKey) return trail;
    trailKey = key;
    const recipe = controller.exportRecipe();
    trail = recipe.motion ? motionTrailPoints({ recipe, nodeId }) : { points: [], times: [], keys: [] };
    return trail;
  }

  function draw() {
    frameId = 0;
    if (disposed) return;
    if (!wanted()) {
      svg.toggleAttribute('hidden', true);
      drawnKey = '';
      return;
    }
    const current = trailFor(controller.selectedNodeId);
    if (current.points.length === 0) {
      svg.toggleAttribute('hidden', true);
      schedule();
      return;
    }
    const pose = JSON.stringify([controller.viewCamera, controller.viewportWidth, controller.viewportHeight, controller.motionTime, trailKey]);
    if (pose !== drawnKey) {
      drawnKey = pose;
      const project = controller.worldPointProjector();
      const projected = current.points.map(point => project(point));
      const data = pathOf(projected);
      const shapes = [shape('path', { class: 'crucible-studio-motion-trail-edge', d: data }), shape('path', { class: 'crucible-studio-motion-trail-line', d: data })];
      for (const key of current.keys) {
        const point = projected[key.index];
        if (point.visible) shapes.push(shape('circle', { class: 'crucible-studio-motion-trail-key', cx: point.x.toFixed(1), cy: point.y.toFixed(1), r: TICK_RADIUS_PIXELS }));
      }
      const now = project(trailPointAtTime(current, controller.motionTime));
      if (now.visible) shapes.push(shape('circle', { class: 'crucible-studio-motion-trail-now', cx: now.x.toFixed(1), cy: now.y.toFixed(1), r: MARKER_RADIUS_PIXELS }));
      svg.replaceChildren(...shapes);
      svg.toggleAttribute('hidden', false);
    }
    schedule();
  }

  function schedule() {
    if (frameId || disposed || !view?.requestAnimationFrame || !wanted()) return;
    frameId = view.requestAnimationFrame(draw);
  }

  const unsubscribe = settings.subscribe(() => {
    drawnKey = '';
    draw();
  });
  const workspaceWatcher = view?.MutationObserver ? new view.MutationObserver(() => {
    drawnKey = '';
    draw();
  }) : null;
  workspaceWatcher?.observe(root, { attributes: true, attributeFilter: ['data-workspace'] });
  draw();
  return {
    refresh() {
      drawnKey = '';
      schedule();
      if (!frameId) draw();
    },
    dispose() {
      disposed = true;
      unsubscribe();
      workspaceWatcher?.disconnect();
      if (frameId) view?.cancelAnimationFrame?.(frameId);
      svg.remove();
    },
  };
}

registerStudioInstanceHook(context => {
  let trailView = null;
  const ensure = () => {
    trailView ??= createTrailView(context, motionTrailSettings());
    return trailView;
  };
  const stopWatching = motionTrailSettings().subscribe(() => { if (motionTrailSettings().get()) ensure(); });
  return {
    onChange: () => {
      if (motionTrailSettings().get() || trailView) ensure().refresh();
    },
    dispose: () => {
      stopWatching();
      trailView?.dispose();
    },
  };
});
