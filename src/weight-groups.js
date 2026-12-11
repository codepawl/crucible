import { GROUP_PREFIX, vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { normalizeWeights } from './weight-normalize.js';
import {
  describeValue, meshWithPoint, readGroups, requireMesh, requireOptions, toolError,
} from './weight-shared.js';

// Group management for skin weights (#3752): rename and delete whole vertex groups. A group is the point attribute
// "group:<name>", so both rebuild the point attributes of a new mesh and never touch the input. Other things on the mesh
// that name a group (a modifier's `group`, a hair density, a cloth pin) are NOT updated: they keep the old name.

const RENEWAL_KEYS = ['groups', 'bones', 'lockedGroups', 'maxInfluences', 'epsilon'];

function requireGroupName(tool, option, value) {
  if (typeof value !== 'string' || value === '') {
    throw toolError(tool, `${option} must be a group name such as "arm.L"; got ${describeValue(value)}.`);
  }
}

/**
 * renameWeightGroup(mesh, { from, to }): the group `from` is called `to`, with the same values and in the same place in the
 * list of groups. Refuses an unknown `from` and a `to` that is already a group. Returns the usual { mesh, weights, summary }:
 * `weights` holds the renamed group by its new name and the summary is { changedVertices: 0, maxChange: 0, renamed: { from, to } }.
 */
export function renameWeightGroup(mesh, options = {}) {
  const tool = 'renameWeightGroup';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['from', 'to']);
  requireGroupName(tool, 'from', options.from);
  requireGroupName(tool, 'to', options.to);
  const known = vertexGroupNames(mesh);
  if (!known.includes(options.from)) {
    throw toolError(tool, `unknown vertex group ${options.from}. Known groups: ${known.join(', ') || 'none'}.`);
  }
  if (options.to === options.from) throw toolError(tool, `to is the same name as from (${options.from}). Pass a new name.`);
  if (known.includes(options.to)) {
    throw toolError(tool, `a vertex group named ${options.to} already exists. Pass a name that is not in ${known.join(', ')}, or delete that group first.`);
  }
  const values = Float32Array.from(vertexGroupWeights(mesh, options.from));
  const point = {};
  for (const [name, attribute] of Object.entries(mesh.attributes.point)) {
    if (name === GROUP_PREFIX + options.from) point[GROUP_PREFIX + options.to] = { data: values, size: 1 };
    else point[name] = attribute;
  }
  return {
    mesh: meshWithPoint(mesh, point),
    weights: { [options.to]: values },
    summary: { changedVertices: 0, maxChange: 0, renamed: { from: options.from, to: options.to } },
  };
}

function readRenormalize(tool, deleted, renormalize) {
  if (renormalize === undefined || renormalize === false) return null;
  if (renormalize === true) {
    throw toolError(tool, 'renormalize: true cannot tell skin groups from masks. Pass renormalize: { groups: [...] } with the skin group names that stay, or { bones: [...] } with the bone names.');
  }
  requireOptions(`${tool} renormalize`, renormalize, RENEWAL_KEYS);
  const listed = [...(renormalize.groups ?? []), ...(renormalize.lockedGroups ?? [])].filter(name => deleted.includes(name));
  if (listed.length) {
    throw toolError(tool, `renormalize lists ${[...new Set(listed)].join(', ')}, which this call deletes. List only the groups that stay.`);
  }
  return renormalize;
}

/**
 * deleteWeightGroups(mesh, { groups, renormalize }): removes the named groups; the others keep their values and their order.
 * Without `renormalize` that is all, so vertices that summed to 1 may now sum to less. With
 * renormalize: { groups | bones, lockedGroups, maxInfluences, epsilon } (the options of normalizeWeights, over every vertex)
 * the groups that stay are normalised after the removal; `summary.problems` is the report of that normalise. Returns
 * { mesh, weights, summary }: `weights` holds the groups the renormalise wrote (none without it), and the summary has
 * `deleted` (the names, in the order given) next to { changedVertices, maxChange } of that step.
 */
export function deleteWeightGroups(mesh, options = {}) {
  const tool = 'deleteWeightGroups';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['groups', 'renormalize']);
  const names = readGroups(tool, mesh, { groups: options.groups }, { required: true });
  const renormalize = readRenormalize(tool, names, options.renormalize);
  const doomed = new Set(names.map(name => GROUP_PREFIX + name));
  const point = Object.fromEntries(Object.entries(mesh.attributes.point).filter(([name]) => !doomed.has(name)));
  const stripped = meshWithPoint(mesh, point);
  if (!renormalize) {
    return { mesh: stripped, weights: {}, summary: { changedVertices: 0, maxChange: 0, deleted: names } };
  }
  const normalized = normalizeWeights(stripped, renormalize);
  return { mesh: normalized.mesh, weights: normalized.weights, summary: { ...normalized.summary, deleted: names } };
}
