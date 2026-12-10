// The Mesh problems tab: lists what is wrong with the selected mesh, one row per kind of problem with its count, and a click on a row
// selects the faces (or the vertices, for a loose vertex) of that problem in Edit mode so the person sees where it is.
// The check is the library's mesh check. It runs only while this tab is open, a moment after the mesh changes, and once per mesh:
// a selection change on a large mesh paints first and never waits for it.
import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { selectableKindsOf, selectByProblem } from './mesh-select-problems.js';
import { hasStudioTab, registerStudioStyle, registerStudioTab } from './studio-registry.js';

const TAB_ID = 'mesh-problems';
const CHECK_DELAY_MS = 120;
// The spatial checks build a BVH each, so they run only on meshes small enough for that to stay quick.
const SPATIAL_CHECK_FACE_LIMIT = 20000;
const NO_SELECTION = 'Select a mesh to look for problems.';
const NO_MESH = 'This object draws no mesh to check.';
const MORE_THAN_ONE_MESH = 'This object draws more than one mesh. Select one of them to look for problems.';
const CHECKING = 'Checking the mesh.';
const CLEAN = 'No problems found.';

const PROBLEM_TITLES = Object.freeze({
  'non-manifold-edge': 'Edges shared by three or more faces',
  'boundary-edge': 'Open edges',
  'inconsistent-winding': 'Flipped faces',
  'degenerate-face': 'Faces with no area',
  'inverted-part': 'Parts turned inside out',
  'loose-vertex': 'Loose vertices',
  'folded-face': 'Folded edges',
  'non-planar-quad': 'Bent quads',
  'skewed-quad': 'Skewed quads',
  'intersecting-parts': 'Parts that cross',
  'self-intersection': 'Parts that cut through themselves',
  'thin-wall': 'Thin walls',
  'floating-part': 'Floating parts',
  asymmetric: 'Mirror mismatches',
});

registerStudioStyle(`
.crucible-studio .crucible-studio-problems-body { padding: var(--studio-space-12); }
.crucible-studio-problems {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-12);
}
.crucible-studio-problems [hidden] { display: none; }
.crucible-studio-problems-list { display: grid; gap: var(--studio-space-8); }
.crucible-studio .crucible-studio-problems-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  text-align: start;
  white-space: normal;
  min-inline-size: 0;
}
.crucible-studio button.crucible-studio-problems-row { background: var(--studio-surface); }
.crucible-studio-problems-row .crucible-studio-icon { inline-size: 16px; block-size: 16px; }
.crucible-studio-problems-row[data-outcome="error"] .crucible-studio-icon,
.crucible-studio-problems-row[data-outcome="warning"] .crucible-studio-icon { color: var(--studio-warning); }
.crucible-studio-problems-row[data-outcome="pass"] .crucible-studio-icon { color: var(--studio-ok); }
.crucible-studio-problems-title { min-inline-size: 0; overflow-wrap: anywhere; }
.crucible-studio-problems-count { font-weight: 600; font-variant-numeric: tabular-nums; }
.crucible-studio-problems-row[data-selectable="false"] { color: var(--studio-muted); }
/* An empty slot wears a dashed border on a quiet surface, with equal padding on all four sides. */
.crucible-studio-problems-empty {
  margin: 0;
  padding: var(--studio-space-12);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 30%, transparent);
  border-radius: var(--studio-radius-control);
  color: var(--studio-muted);
}
`);

/** The rows of one lint report: a plain-words title, the count, and the element kind a click selects (null when the problem cannot be selected). */
export function problemRows(problems) {
  return problems.map(problem => {
    const kinds = selectableKindsOf(problem.kind);
    return {
      code: problem.kind,
      title: PROBLEM_TITLES[problem.kind] ?? problem.kind,
      count: problem.flipFaces?.length ?? problem.count,
      severity: problem.severity,
      selectAs: kinds === null ? null : kinds.includes('faces') ? 'faces' : 'verts',
    };
  });
}

/** The parts a node draws (a part is named by its node's id, with a slot or instance suffix after a slash) that have triangles. */
function partsOfNode(scene, nodeId) {
  return scene.parts.filter(part => part.name.split('/')[0] === nodeId && part.geometry?.indices?.length > 0);
}

function geometryOfParts(parts) {
  return parts.length === 1 ? parts[0].geometry : wholeGeometryOfParts(parts);
}

let checkerLoad = null;
function loadChecker() {
  checkerLoad ??= Promise.all([import('./mesh-lint.js'), import('./agent-mesh.js')]).then(([{ lintMesh }, { polygonMeshOf }]) => ({ lintMesh, polygonMeshOf }));
  return checkerLoad;
}

const arrayIds = new WeakMap();
let arrayCounter = 0;
function idOfArray(array) {
  if (!arrayIds.has(array)) arrayIds.set(array, ++arrayCounter);
  return arrayIds.get(array);
}

export function createMeshProblemsPanel({ documentReference, controller, announce, builders, getMeshEditor, enterMeshEdit, refreshMeshView }) {
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-problems' });
  const emptySlot = createElement(documentReference, 'p', { className: 'crucible-studio-problems-empty' });
  const list = createElement(documentReference, 'div', { className: 'crucible-studio-problems-list', attributes: { 'aria-live': 'polite' } });
  element.append(emptySlot, list);

  let shown = null;
  let scheduledKey = null;
  let timer = null;
  let disposed = false;

  function targetOf() {
    const nodeId = controller.selectedNodeId;
    if (!nodeId) return { refusal: NO_SELECTION };
    const parts = partsOfNode(controller.scene, nodeId);
    if (parts.length === 0) return { refusal: NO_MESH };
    if (!parts.every(part => part.geometry.positions === parts[0].geometry.positions)) return { refusal: MORE_THAN_ONE_MESH };
    const key = `${nodeId}|${parts.map(part => `${idOfArray(part.geometry.positions)}:${idOfArray(part.geometry.indices)}`).join(';')}`;
    return { nodeId, parts, key };
  }

  function showEmpty(message) {
    list.replaceChildren();
    emptySlot.textContent = message;
    emptySlot.hidden = false;
  }

  function cleanRow() {
    return createElement(documentReference, 'div', { className: 'crucible-studio-problems-row', dataset: { code: 'ok', outcome: 'pass', selectable: 'false' } },
      createIcon(documentReference, 'check'),
      createElement(documentReference, 'span', { className: 'crucible-studio-problems-title', textContent: CLEAN }),
      createElement(documentReference, 'span'));
  }

  function rowElement(row) {
    const clickable = row.selectAs !== null;
    const children = [
      createIcon(documentReference, 'warning'),
      createElement(documentReference, 'span', { className: 'crucible-studio-problems-title', textContent: row.title }),
      createElement(documentReference, 'span', { className: 'crucible-studio-problems-count', textContent: String(row.count) }),
    ];
    const properties = { className: 'crucible-studio-problems-row', dataset: { code: row.code, outcome: row.severity, selectable: clickable ? 'true' : 'false' } };
    if (!clickable) return createElement(documentReference, 'div', properties, ...children);
    const button = createElement(documentReference, 'button', { ...properties, type: 'button' }, ...children);
    button.addEventListener('click', () => { void choose(row); });
    return button;
  }

  function render() {
    emptySlot.hidden = true;
    list.replaceChildren(...(shown.rows.length === 0 ? [cleanRow()] : shown.rows.map(rowElement)));
  }

  async function choose(row) {
    if (!shown) return null;
    const { nodeId } = shown;
    if (!getMeshEditor()?.active || getMeshEditor().nodeId !== nodeId) await enterMeshEdit();
    const editor = getMeshEditor();
    if (!editor?.active || editor.nodeId !== nodeId) return null;
    const mask = selectByProblem(editor.cage.mesh, { problem: row.code }, row.selectAs);
    const indices = [];
    mask.forEach((flag, index) => { if (flag) indices.push(index); });
    const mode = row.selectAs === 'faces' ? 'face' : 'vertex';
    const count = editor.selectElements(mode, indices);
    if (count === null) return null;
    refreshMeshView();
    announce(`Selected ${count} ${row.selectAs === 'faces' ? (count === 1 ? 'face' : 'faces') : (count === 1 ? 'vertex' : 'vertices')} for ${row.title.toLowerCase()}.`);
    return { mode, count };
  }

  async function runCheck(target) {
    const { lintMesh, polygonMeshOf } = await loadChecker();
    if (disposed || scheduledKey !== target.key) return;
    try {
      const mesh = polygonMeshOf(geometryOfParts(target.parts));
      const report = lintMesh(mesh, { geometry: mesh.faceCount <= SPATIAL_CHECK_FACE_LIMIT, topology: false, collect: true });
      shown = { key: target.key, nodeId: target.nodeId, rows: problemRows(report.problems) };
      render();
    } catch (error) {
      shown = null;
      showEmpty(error.message);
      announce(error.message);
    }
  }

  function sync() {
    const target = targetOf();
    if (target.refusal) {
      clearTimeout(timer);
      shown = null;
      scheduledKey = null;
      showEmpty(target.refusal);
      return;
    }
    if (shown?.key === target.key) {
      render();
      return;
    }
    shown = null;
    showEmpty(CHECKING);
    if (scheduledKey === target.key) return;
    scheduledKey = target.key;
    clearTimeout(timer);
    // A drag in Edit mode replaces the vertex arrays every frame, so the check waits for the mesh to rest.
    timer = setTimeout(() => { void runCheck(target); }, CHECK_DELAY_MS);
  }

  return {
    element,
    sync,
    choose,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

if (!hasStudioTab(TAB_ID)) {
  registerStudioTab({
    id: TAB_ID,
    label: 'Mesh problems',
    icon: 'warning',
    order: 38,
    // Build only: Export locks the outliner and shows the saved shot, so a click would select nothing visible.
    workspaces: [{ id: 'build', order: 38 }],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-problems-body',
    createPanel: createMeshProblemsPanel,
  });
}
