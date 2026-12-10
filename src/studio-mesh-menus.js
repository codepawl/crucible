// Edit-mode menus of Studio: Delete (X), Merge (M), Separate (P), Symmetrize and the Mesh tools context menu
// (right-click in the edit-mode viewport or the rail button). Kept separate so studio.js stays focused on layout.
import { SELECT_BY_ENTRIES, runSelectEntry, selectEntryAvailability } from './studio-mesh-select-entries.js';

const SELECT_ICONS = Object.freeze({ vertex: 'meshVertex', edge: 'meshEdge', face: 'meshFace' });

const SYMMETRIZE_DIRECTIONS = Object.freeze([
  Object.freeze({ axis: 'x', keep: 'positive', label: '+X to -X' }),
  Object.freeze({ axis: 'x', keep: 'negative', label: '-X to +X' }),
  Object.freeze({ axis: 'y', keep: 'positive', label: '+Y to -Y' }),
  Object.freeze({ axis: 'y', keep: 'negative', label: '-Y to +Y' }),
  Object.freeze({ axis: 'z', keep: 'positive', label: '+Z to -Z' }),
  Object.freeze({ axis: 'z', keep: 'negative', label: '-Z to +Z' }),
]);

/** Builds the edit-mode popovers and returns them with `openMeshMenu`, `openToolsAt` and `isOpen`. */
export function createMeshMenus({
  createMenuPopover,
  createMenuItem,
  controller,
  getCanvas,
  openPopoverAt,
  getMeshEditor,
  separateMeshSelection,
  onStartTool = () => {},
  onTopologyApplied,
  announce = () => {},
}) {
  let lastMenuPoint = null;

  const applyEdit = action => {
    const editor = getMeshEditor();
    if (!editor) {
      return;
    }
    action(editor);
    onTopologyApplied();
  };

  const separatePopover = createMenuPopover(
    'crucible-studio-pop-separate',
    createMenuItem('Selection', 'mesh.separate', () => separateMeshSelection(), 'duplicate'),
  );
  const meshDeletePopover = createMenuPopover(
    'crucible-studio-pop-mesh-delete',
    createMenuItem('Delete Faces', '', () => applyEdit(editor => editor.deleteFaces()), 'remove'),
    createMenuItem('Delete Loose', '', () => applyEdit(editor => editor.deleteLoose()), 'deselect'),
    createMenuItem('Dissolve Vertices', '', () => applyEdit(editor => editor.dissolve('vertices')), 'meshVertex'),
    createMenuItem('Dissolve Edges', '', () => applyEdit(editor => editor.dissolve('edges')), 'meshEdge'),
    createMenuItem('Dissolve Faces', '', () => applyEdit(editor => editor.dissolve('faces')), 'meshFace'),
  );
  const meshMergeCenterItem = createMenuItem('At Center', '', () => applyEdit(editor => editor.merge('center')), 'meshVertex');
  const meshMergeFirstItem = createMenuItem('At First', '', () => applyEdit(editor => editor.merge('first')), 'meshVertex');
  const meshMergeLastItem = createMenuItem('At Last', '', () => applyEdit(editor => editor.merge('last')), 'meshVertex');
  const meshMergeCollapseItem = createMenuItem('Collapse', '', () => applyEdit(editor => editor.merge('collapse')), 'meshVertex');
  const meshMergeByDistanceItem = createMenuItem('By Distance', '', () => applyEdit(editor => editor.mergeByDistance()), 'modifierWeld');
  const meshMergePopover = createMenuPopover(
    'crucible-studio-pop-mesh-merge',
    meshMergeCenterItem,
    meshMergeFirstItem,
    meshMergeLastItem,
    meshMergeCollapseItem,
    meshMergeByDistanceItem,
  );
  const meshSymmetrizePopover = createMenuPopover(
    'crucible-studio-pop-mesh-symmetrize',
    ...SYMMETRIZE_DIRECTIONS.map(({ axis, keep, label }) => createMenuItem(
      label,
      '',
      () => applyEdit(editor => editor.symmetrize({ axis, keep })),
      'seeThrough',
    )),
  );

  // Select by: one row per rule of the library. A row dims, with its reason as the tooltip, when the mode or the selection does not fit.
  const selectByRows = SELECT_BY_ENTRIES.map((candidate, position) => {
    const row = createMenuItem(candidate.label, '', event => chooseSelectEntry(candidate, event.shiftKey), SELECT_ICONS[candidate.modes[0]]);
    row.dataset.selectBy = candidate.id;
    if (position === 0 || SELECT_BY_ENTRIES[position - 1].group !== candidate.group) row.dataset.groupStart = 'true';
    return row;
  });
  const selectByPopover = createMenuPopover('crucible-studio-pop-mesh-select-by', ...selectByRows);

  async function chooseSelectEntry(candidate, extend) {
    const editor = getMeshEditor();
    const row = selectByRows.find(candidateRow => candidateRow.dataset.selectBy === candidate.id);
    if (!editor || row.getAttribute('aria-disabled') === 'true') return;
    const outcome = await runSelectEntry(candidate, editor, { extend });
    announce(outcome.ok ? outcome.message : `${candidate.label}: ${outcome.message}`);
    if (outcome.ok) onTopologyApplied();
  }

  function syncSelectByRows() {
    const editor = getMeshEditor();
    const state = { active: Boolean(editor?.active), mode: editor?.mode, selectedCount: editor?.selection?.indices.length ?? 0 };
    SELECT_BY_ENTRIES.forEach((candidate, position) => {
      const { enabled, reason } = selectEntryAvailability(candidate, state);
      selectByRows[position].setAttribute('aria-disabled', enabled ? 'false' : 'true');
      selectByRows[position].title = reason;
    });
  }

  function syncMergeItems() {
    const editor = getMeshEditor();
    const isAtFirstOrLastAvailable = editor?.mode === 'vertex';
    for (const item of [meshMergeFirstItem, meshMergeLastItem]) {
      item.setAttribute('aria-disabled', isAtFirstOrLastAvailable ? 'false' : 'true');
    }
  }

  function openMeshMenu(popover) {
    const editor = getMeshEditor();
    const bounds = getCanvas().getBoundingClientRect();
    const centre = editor?.selectionCentre;
    const pixel = centre ? controller.projectWorldPoint(centre) : null;
    syncMergeItems();
    const pointX = bounds.left + (pixel?.x ?? bounds.width / 2);
    const pointY = bounds.top + (pixel?.y ?? bounds.height / 2);
    lastMenuPoint = [pointX, pointY];
    openPopoverAt(popover, pointX, pointY);
  }

  function openSubmenu(popover) {
    syncMergeItems();
    syncSelectByRows();
    if (lastMenuPoint) {
      openPopoverAt(popover, ...lastMenuPoint);
      return;
    }
    const toolsBox = meshToolsPopover.getBoundingClientRect?.();
    if (toolsBox && toolsBox.width > 0) {
      openPopoverAt(popover, toolsBox.left, toolsBox.top);
      return;
    }
    openMeshMenu(popover);
  }

  function openToolsAt(clientX, clientY) {
    lastMenuPoint = [clientX, clientY];
    openPopoverAt(meshToolsPopover, clientX, clientY);
  }

  const mergeRow = createMenuItem('Merge…', 'mesh.mergeMenu', () => openSubmenu(meshMergePopover), 'meshVertex');
  mergeRow.dataset.groupStart = 'true';

  const selectByRow = createMenuItem('Select by…', '', () => openSubmenu(selectByPopover), 'deselect');
  selectByRow.dataset.groupStart = 'true';

  const meshToolsPopover = createMenuPopover(
    'crucible-studio-pop-mesh-tools',
    createMenuItem('Rotate', 'tool.rotate', () => onStartTool('rotate'), 'rotate'),
    createMenuItem('Scale', 'tool.scale', () => onStartTool('scale'), 'scale'),
    createMenuItem('Extrude individual', '', () => onStartTool('extrudeIndividual'), 'meshFace'),
    createMenuItem('Inset individual', '', () => onStartTool('insetIndividual'), 'meshFace'),
    createMenuItem('Bevel', 'mesh.bevel', () => onStartTool('bevel'), 'angle'),
    createMenuItem('Bevel vertices', '', () => onStartTool('bevelVertices'), 'meshVertex'),
    createMenuItem('Loop cut', 'mesh.loopCut', () => onStartTool('loopCut'), 'meshEdge'),
    createMenuItem('Slide', 'mesh.slide', () => onStartTool('slide'), 'translate'),
    createMenuItem('Knife cut', 'mesh.knife', () => onStartTool('knife'), 'edit'),
    createMenuItem('Make face / edge', 'mesh.makeFace', () => applyEdit(editor => editor.makeFace()), 'meshFace'),
    createMenuItem('Connect vertices', 'mesh.connectVerts', () => applyEdit(editor => editor.connectVerts()), 'meshEdge'),
    createMenuItem('Rip', 'mesh.rip', () => applyEdit(editor => editor.rip()), 'duplicateObject'),
    createMenuItem('Fill', '', () => applyEdit(editor => editor.fill()), 'meshFace'),
    createMenuItem('Grid fill', '', () => applyEdit(editor => editor.gridFill()), 'grid'),
    createMenuItem('Bridge edge loops', '', () => applyEdit(editor => editor.bridge()), 'link'),
    createMenuItem('Subdivide', '', () => applyEdit(editor => editor.subdivide()), 'tierBalanced'),
    createMenuItem('Edge crease', 'mesh.crease', () => applyEdit(editor => editor.toggleCrease()), 'handle'),
    createMenuItem('Mark seam', '', () => applyEdit(editor => editor.toggleEdgeMark('seam')), 'meshEdge'),
    createMenuItem('Mark sharp', '', () => applyEdit(editor => editor.toggleEdgeMark('sharp')), 'tierSharp'),
    createMenuItem('Recalculate normals', 'mesh.recalcNormals', () => applyEdit(editor => editor.recalcNormals()), 'reset'),
    createMenuItem('Flip normals', '', () => applyEdit(editor => editor.flipNormals()), 'modifierSmoothByAngle'),
    createMenuItem('Symmetrize…', '', () => openSubmenu(meshSymmetrizePopover), 'seeThrough'),
    mergeRow,
    createMenuItem('Separate…', 'mesh.separate', () => openSubmenu(separatePopover), 'duplicate'),
    createMenuItem('Delete / Dissolve…', 'mesh.deleteMenu', () => openSubmenu(meshDeletePopover), 'remove'),
    selectByRow,
  );
  meshToolsPopover.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') {
      lastMenuPoint = null;
    }
  });

  const popovers = [separatePopover, meshDeletePopover, meshMergePopover, meshSymmetrizePopover, selectByPopover, meshToolsPopover];
  const isOpen = () => popovers.some(popover => {
    try {
      return popover.matches(':popover-open');
    } catch {
      return false;
    }
  });

  return {
    separatePopover,
    meshDeletePopover,
    meshMergePopover,
    meshSymmetrizePopover,
    selectByPopover,
    meshToolsPopover,
    popovers,
    openMeshMenu,
    openToolsAt,
    isOpen,
  };
}
