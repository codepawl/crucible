// The key buttons on the Object and scene inspector rows: filled when the target has a key on that channel at the
// playhead, and a click puts one there or takes it away. Supports node pose rows (`translation`, `rotation`, `scale`),
// `visible`, and additional engine channels (`light`, `camera`, `material`, `morph`).
import { channelKeyAt, POSE_PROPERTIES, propertyKeyAt } from './studio-property-keys.js';
import { nodeGeometrySpec } from './studio-own-mesh.js';

export const PROPERTY_LABELS = Object.freeze({
  translation: 'position',
  rotation: 'rotation',
  scale: 'scale',
  visible: 'visibility',
  opacity: 'opacity',
});

export const CHANNEL_KEY_PRESETS = Object.freeze({
  visible: Object.freeze({ kind: 'node', property: 'visible', label: 'visibility' }),
  light: Object.freeze({ kind: 'light', property: 'intensity', label: 'light intensity' }),
  camera: Object.freeze({ kind: 'camera', property: 'fov', label: 'camera FOV' }),
  material: Object.freeze({ kind: 'material', property: 'color', label: 'material color' }),
  morph: Object.freeze({ kind: 'morph', property: 'weight', label: 'shape key weight' }),
});

function appendKeyButton(container, button) {
  const head = container.querySelector('.crucible-studio-field-head') ?? container;
  head.append(button);
}

function buildPoseButton({ property, row, controller, createIconButton, announce }) {
  const label = `Key ${PROPERTY_LABELS[property]}`;
  const button = createIconButton('keyframe', label, {
    className: 'crucible-studio-mini-btn crucible-studio-key-toggle',
    dataset: { property },
    attributes: { 'aria-pressed': 'false' },
  });
  button.addEventListener('click', () => {
    const nodeId = controller.selectedNodeId;
    if (!nodeId) {
      return;
    }
    try {
      const added = controller.togglePropertyKeyframe(nodeId, property);
      announce(`${added ? 'Keyed' : 'Removed the key of'} ${PROPERTY_LABELS[property]} at ${controller.motionTime.toFixed(2)} s`);
    } catch (error) {
      announce(error);
    }
  });
  appendKeyButton(row.container, button);
  return {
    property,
    button,
    sync(tracks, recipe) {
      const nodeId = controller.selectedNodeId;
      const keyed = Boolean(nodeId && propertyKeyAt(tracks, nodeId, property, controller.motionTime));
      button.setAttribute('aria-pressed', keyed ? 'true' : 'false');
      button.disabled = !nodeId;
      return recipe;
    },
  };
}

function buildChannelButton({ entry, controller, createIconButton, announce }) {
  const labelText = entry.label ?? `${entry.kind ?? 'channel'} ${entry.property ?? ''}`.trim();
  const button = createIconButton('keyframe', `Key ${labelText}`, {
    className: 'crucible-studio-mini-btn crucible-studio-key-toggle',
    dataset: { channel: entry.key ?? labelText },
    attributes: { 'aria-pressed': 'false' },
  });
  button.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const target = entry.resolveTarget(controller, recipe);
    if (!target) {
      return;
    }
    try {
      const value = entry.resolveValue ? entry.resolveValue(controller, recipe) : undefined;
      const added = controller.toggleChannelKeyframe(target, value);
      announce(`${added ? 'Keyed' : 'Removed the key of'} ${labelText} at ${controller.motionTime.toFixed(2)} s`);
    } catch (error) {
      announce(error);
    }
  });
  appendKeyButton(entry.container, button);
  return {
    property: entry.key ?? labelText,
    button,
    sync(tracks, recipe) {
      const target = entry.resolveTarget(controller, recipe);
      const keyed = Boolean(target && channelKeyAt(tracks, target, controller.motionTime));
      button.setAttribute('aria-pressed', keyed ? 'true' : 'false');
      button.disabled = !target;
    },
  };
}

function defaultTargetResolver(property) {
  if (property === 'visible' || property === 'opacity') {
    return controller => (controller.selectedNodeId ? { kind: 'node', id: controller.selectedNodeId, property } : null);
  }
  const preset = CHANNEL_KEY_PRESETS[property];
  if (preset.kind === 'camera') {
    return () => ({ kind: 'camera', property: preset.property });
  }
  if (preset.kind === 'light') {
    return controller => {
      const key = controller.selectedObjectKey;
      return typeof key === 'string' && /^(point|spot|area):\d+$/.test(key) ? { kind: 'light', id: key, property: preset.property } : null;
    };
  }
  if (preset.kind === 'material') {
    return (controller, recipe) => {
      const node = recipe.nodes?.find(candidate => candidate.id === controller.selectedNodeId);
      return node?.material ? { kind: 'material', id: node.material, property: preset.property } : null;
    };
  }
  return (controller, recipe) => {
    const node = recipe.nodes?.find(candidate => candidate.id === controller.selectedNodeId);
    const geometry = nodeGeometrySpec(recipe, node);
    const firstKey = geometry?.shapeKeys?.[0]?.name ?? null;
    return firstKey ? { kind: 'morph', id: firstKey, property: preset.property } : null;
  };
}

/**
 * `rows` maps a pose property (`translation`, `rotation`, `scale`) or channel shorthand (`visible`, `light`, `camera`, `material`, `morph`)
 * to its row (`{ container }`); optional `channelRows` adds custom channel targets (`{ key, label, container, resolveTarget, resolveValue }`).
 */
export function createPropertyKeyButtons({ controller, rows = {}, channelRows = [], createIconButton, announce }) {
  const buttons = [];
  for (const [property, row] of Object.entries(rows)) {
    if (POSE_PROPERTIES.includes(property)) {
      buttons.push(buildPoseButton({ property, row, controller, createIconButton, announce }));
    } else if (property === 'visible' || property === 'opacity' || Object.hasOwn(CHANNEL_KEY_PRESETS, property)) {
      const preset = CHANNEL_KEY_PRESETS[property];
      const label = PROPERTY_LABELS[property] ?? preset.label;
      buttons.push(buildChannelButton({
        entry: {
          key: property,
          label,
          container: row.container,
          resolveTarget: row.resolveTarget ?? defaultTargetResolver(property),
          resolveValue: row.resolveValue,
        },
        controller,
        createIconButton,
        announce,
      }));
    } else {
      throw new RangeError(`Unsupported key button row "${property}".`);
    }
  }
  for (const entry of channelRows) {
    buttons.push(buildChannelButton({ entry, controller, createIconButton, announce }));
  }

  function sync() {
    const recipe = controller.exportRecipe();
    const tracks = recipe.motion?.tracks ?? [];
    for (const item of buttons) {
      item.sync(tracks, recipe);
    }
  }

  return { sync };
}
