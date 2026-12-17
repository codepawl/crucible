import { invalidField } from './field-error.js';
import { nodeUnrenderedCollectionId, unrenderedCollectionIds } from './scene-collections.js';

// Per-part display and pick state (#3895), stored as three node properties so every recipe reader, saver and undo step
// already carries them:
//   properties.display     "wire" or "bounds"; absent means solid. Changes only how the part draws in an interactive
//                          viewport; a final render ignores it.
//   properties.selectable  false keeps viewport clicks, box select and select all off the part; absent means true. The
//                          Scene list and an agent that names the part still reach it.
//   properties.render      false skips the part in a final render; absent means true. The viewport still draws it.
// The default of each is the absent key, so a recipe that never sets them keeps its bytes. A part that is locked refuses
// an agent's change of these (a lock covers every field of the node) and accepts a person's (library or Studio).

export const DISPLAY_MODES = Object.freeze(['solid', 'wire', 'bounds']);
const MAXIMUM_PARTS = 64;
const FIELDS = ['parts', 'display', 'selectable', 'render'];

export const displayOf = node => (DISPLAY_MODES.includes(node.properties?.display) ? node.properties.display : 'solid');
export const isSelectable = node => node.properties?.selectable !== false;
export const rendersInFinal = (node, collectionsOrUnrendered = undefined, nodesById = undefined) => {
  if (node?.properties?.render === false || node?.collectionRender === false) return false;
  if (!collectionsOrUnrendered) return true;
  const unrendered = collectionsOrUnrendered instanceof Set ? collectionsOrUnrendered : unrenderedCollectionIds(collectionsOrUnrendered);
  return !nodeUnrenderedCollectionId(node, unrendered, nodesById);
};

function checkedParts(recipe, parts) {
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAXIMUM_PARTS || parts.some(id => typeof id !== 'string')) {
    throw invalidField('set-display.parts', parts, `a list of 1 to ${MAXIMUM_PARTS} node IDs, such as ["reference-car"]`, TypeError);
  }
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  const unknown = parts.filter(id => !byId.has(id));
  if (unknown.length > 0) {
    throw invalidField('set-display.parts', unknown.join(', '), `existing node IDs (${[...byId.keys()].slice(0, 8).join(', ')}); nothing was changed`, RangeError);
  }
  return [...new Set(parts)].map(id => byId.get(id));
}

function checkedValues({ display, selectable, render }) {
  if (display === undefined && selectable === undefined && render === undefined) {
    throw invalidField('set-display', 'no change', 'at least one of display (solid, wire or bounds), selectable (true or false) or render (true or false)', TypeError);
  }
  if (display !== undefined && !DISPLAY_MODES.includes(display)) {
    throw invalidField('set-display.display', display, `one of ${DISPLAY_MODES.join(', ')}`, TypeError);
  }
  for (const [name, value] of [['selectable', selectable], ['render', render]]) {
    if (value !== undefined && typeof value !== 'boolean') throw invalidField(`set-display.${name}`, value, 'true or false', TypeError);
  }
}

// The default is stored as no key, so setting a default back restores the original bytes.
function withKey(properties, key, value, isDefault) {
  const { [key]: removed, ...others } = properties;
  return isDefault ? others : { ...others, [key]: value };
}

function setDisplay(recipe, fields) {
  const nodes = checkedParts(recipe, fields.parts);
  checkedValues(fields);
  for (const node of nodes) {
    let properties = node.properties ?? {};
    if (fields.display !== undefined) properties = withKey(properties, 'display', fields.display, fields.display === 'solid');
    if (fields.selectable !== undefined) properties = withKey(properties, 'selectable', false, fields.selectable);
    if (fields.render !== undefined) properties = withKey(properties, 'render', false, fields.render);
    if (Object.keys(properties).length === 0) delete node.properties;
    else node.properties = properties;
  }
  const changes = ['display', 'selectable', 'render'].filter(name => fields[name] !== undefined).map(name => `${name} ${fields[name]}`);
  return { summary: `set ${changes.join(', ')} on ${nodes.length} part${nodes.length === 1 ? '' : 's'}` };
}

export const DISPLAY_OPERATORS = Object.freeze({
  'set-display': {
    fields: FIELDS,
    describe: 'sets how 1 to 64 parts draw in a viewport or preview (display solid, wire or bounds), whether a click or box select can pick them (selectable) and whether a final render draws them (render); a locked part is refused',
    run: setDisplay,
  },
});

/**
 * The person's side: sets display, selectable or render on parts with one undo step. A plain edit without the agent marker,
 * so a locked part accepts it.
 * @param {object} scene A scene from createAgentScene.
 * @param {{ parts: string[], display?: string, selectable?: boolean, render?: boolean }} fields
 * @returns {number} The scene revision after the change.
 */
export function setPartsDisplay(scene, fields) {
  scene.apply([{ type: 'operator', name: 'set-display', ...fields }], { expectedRevision: scene.revision });
  return scene.revision;
}
