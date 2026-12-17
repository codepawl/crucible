// Pure helpers of the Studio asset browser (#3895): which things a scene can place, the search over them, and the scene
// operations that place one at a point. No DOM here, so every rule is tested on plain data.
import { extractPart, insertPart } from './part-library.js';
import { STUDIO_GENERATOR_GROUPS, STUDIO_PRIMITIVE_GROUPS, buildGeneratorAddOperations, primitiveGeometrySpec } from './studio-templates.js';
import { STUDIO_PRIMITIVE_ICONS } from './studio-icons.js';

export const ASSET_SOURCES = Object.freeze({ shapes: 'Shapes', generators: 'Generators', parts: 'Parts in this scene' });
export const ASSET_KINDS = Object.freeze(['shape', 'generator', 'part']);
export const ASSET_ORIGIN = Object.freeze([0, 0, 0]);
export const ASSET_PAGE_SIZE = 100;
const SHAPE_COLOR = Object.freeze([0.68, 0.44, 0.34]);

function words(text) {
  return String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function titleOf(identifier) {
  const spaced = identifier.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
  return spaced[0].toUpperCase() + spaced.slice(1);
}

function shapeItems() {
  return STUDIO_PRIMITIVE_GROUPS.flatMap(group => group.primitives.map(primitive => {
    const spec = primitiveGeometrySpec(primitive);
    return {
      id: `shape:${primitive}`,
      kind: 'shape',
      source: ASSET_SOURCES.shapes,
      category: group.label,
      name: spec.labelPrefix,
      tags: [group.label.toLowerCase(), spec.geometry.type, 'primitive'],
      icon: STUDIO_PRIMITIVE_ICONS[primitive] ?? 'box',
      primitive,
    };
  }));
}

function generatorItems() {
  return STUDIO_GENERATOR_GROUPS.flatMap(group => group.generators.map(generator => ({
    id: `generator:${generator}`,
    kind: 'generator',
    source: ASSET_SOURCES.generators,
    category: group.label,
    name: titleOf(generator),
    tags: [group.label.toLowerCase(), 'procedural', ...words(generator)],
    icon: group.icon,
    generator,
  })));
}

// A part of the scene is a root node with its children, kept as it is built now; placing it adds a renamed copy.
function partItems(recipe) {
  const nodes = Array.isArray(recipe?.nodes) ? recipe.nodes : [];
  return nodes.filter(node => !node.parent).map(node => ({
    id: `part:${node.id}`,
    kind: 'part',
    source: ASSET_SOURCES.parts,
    category: 'Scene',
    name: node.label ?? titleOf(node.id),
    tags: ['part', 'copy', ...words(node.id)],
    icon: 'box',
    nodeId: node.id,
  }));
}

/** Every placeable item the Studio can list today, in source order: shapes, generators, then the parts of `recipe`. */
export function gatherAssetItems(recipe) {
  return [...shapeItems(), ...generatorItems(), ...partItems(recipe)];
}

function scoreWord(item, word) {
  const nameWords = words(item.name);
  if (nameWords[0] === word) return 0;
  if (nameWords.includes(word)) return 1;
  if (item.name.toLowerCase().includes(word)) return 2;
  if (item.tags.some(tag => tag === word)) return 3;
  if (item.tags.some(tag => tag.includes(word))) return 4;
  if (item.category.toLowerCase().includes(word)) return 5;
  return -1;
}

/** Items that match every word of `query` in name, tag or category, best first (stable among equals). Empty query keeps the order. */
export function searchAssetItems(items, query) {
  const queryWords = words(query ?? '');
  if (queryWords.length === 0) return [...items];
  const scored = [];
  items.forEach((item, index) => {
    const scores = queryWords.map(word => scoreWord(item, word));
    if (scores.some(score => score < 0)) return;
    scored.push({ item, index, rank: scores.reduce((sum, score) => sum + score, 0) });
  });
  scored.sort((first, second) => first.rank - second.rank || first.index - second.index);
  return scored.map(entry => entry.item);
}

/** Groups items by source then category, keeping the first-seen order of both. */
export function groupAssetItems(items) {
  const sources = [];
  for (const item of items) {
    let source = sources.find(entry => entry.source === item.source);
    if (!source) {
      source = { source: item.source, categories: [] };
      sources.push(source);
    }
    let category = source.categories.find(entry => entry.category === item.category);
    if (!category) {
      category = { category: item.category, items: [] };
      source.categories.push(category);
    }
    category.items.push(item);
  }
  return sources;
}

/** The first page of `items` when there are many: { shown, hidden } so the list says how many are left. */
export function pageAssetItems(items, pageCount = 1, pageSize = ASSET_PAGE_SIZE) {
  const limit = Math.max(1, pageCount) * pageSize;
  return { shown: items.slice(0, limit), hidden: Math.max(0, items.length - limit) };
}

export function emptySearchText(query) {
  const trimmed = String(query ?? '').trim();
  return trimmed ? `Nothing matches "${trimmed}". Try one word, such as a shape or a tag.` : 'Nothing to place yet. Add a part to the scene and it shows here.';
}

function freeIdentifier(taken, prefix) {
  let suffix = 1;
  while (taken.has(`${prefix}-${suffix}`)) suffix += 1;
  return `${prefix}-${suffix}`;
}

function liftedBy(translation, point) {
  return [point[0] + translation[0], point[1] + translation[1], point[2] + translation[2]];
}

function shapeOperations(item, recipe, point) {
  const spec = primitiveGeometrySpec(item.primitive, recipe?.schemaVersion ?? 1);
  const geometryId = freeIdentifier(new Set((recipe.geometries ?? []).map(entry => entry.id)), `geo-${item.primitive.toLowerCase()}`);
  const materialId = freeIdentifier(new Set(recipe.materials.map(entry => entry.id)), 'mat');
  const nodeId = freeIdentifier(new Set(recipe.nodes.map(entry => entry.id)), item.primitive.toLowerCase());
  return {
    label: spec.labelPrefix,
    selectNodeId: nodeId,
    operations: [
      { type: 'add-geometry', geometry: { id: geometryId, ...spec.geometry } },
      { type: 'add-material', material: { id: materialId, tag: 'surface', color: [...SHAPE_COLOR], roughness: 0.48, metallic: 0.04 } },
      {
        type: 'add-node',
        node: {
          id: nodeId,
          label: `${spec.labelPrefix} ${nodeId.split('-').pop()}`,
          geometry: geometryId,
          material: materialId,
          translation: liftedBy(spec.translation, point),
          rotation: [...spec.rotation],
          scale: [...spec.scale],
        },
      },
    ],
  };
}

function generatorOperations(item, recipe, point) {
  const { label, nodeId, operations } = buildGeneratorAddOperations(recipe, item.generator);
  const moved = operations.map(operation => {
    if (operation.type === 'add-explosion') return { ...operation, center: liftedBy(operation.center, point) };
    if (operation.type !== 'add-node' || operation.node.id !== nodeId) return operation;
    return { ...operation, node: { ...operation.node, translation: liftedBy(operation.node.translation, point) } };
  });
  // An explosion is an effect with no node of its own, so nothing is selected for it.
  const addsNode = moved.some(operation => operation.type === 'add-node');
  return { label, selectNodeId: addsNode ? nodeId : null, operations: moved };
}

function partOperations(item, recipe, point) {
  const part = extractPart(recipe, item.nodeId);
  const probe = structuredClone(recipe);
  const added = insertPart(probe, part, { at: [...point] });
  return { label: item.name, selectNodeId: added.root, operations: [{ type: 'operator', name: 'insert-part', part, at: [...point] }] };
}

const BUILDERS = Object.freeze({ shape: shapeOperations, generator: generatorOperations, part: partOperations });

/**
 * The scene operations that place `item` with its base at `point` ([x, y, z], default the origin), and the node to select.
 * One call is one batch, so applying it is one undo step. Throws with the kinds to pass when the item is not one of them.
 */
export function buildAssetOperations(item, recipe, point = ASSET_ORIGIN) {
  const build = BUILDERS[item?.kind];
  if (!build) {
    throw new RangeError(`Asset kind ${JSON.stringify(item?.kind)} cannot be placed. Pass an item from gatherAssetItems, whose kind is one of ${ASSET_KINDS.join(', ')}.`);
  }
  if (!Array.isArray(point) || point.length !== 3 || point.some(value => !Number.isFinite(value))) {
    throw new TypeError('Pass the drop point as [x, y, z] with finite numbers.');
  }
  return build(item, recipe, point);
}

/** The place a drop lands: the surface point under the pointer, else the ground (y = 0) along its ray, else null. */
export function dropPointFromRay(ray, surfaceHit) {
  if (surfaceHit?.point) return Array.from(surfaceHit.point);
  const downward = ray?.direction?.[1];
  if (!(downward < -1e-6)) return null;
  const distance = -ray.origin[1] / downward;
  if (!(distance > 0)) return null;
  return [0, 1, 2].map(axis => (axis === 1 ? 0 : ray.origin[axis] + ray.direction[axis] * distance));
}
