import { nodeIsOutsideClipRegion, nodeIsOutsideLocalView } from './studio-local-view-state.js';
// The left drag that selects what lies inside a rectangle: the marquee over the viewport, and the nodes it takes at release.
// A node is taken when the screen box of its bounds touches the rectangle. In mesh edit mode the editor takes the rectangle instead.

/** The screen box of a world box: the least and greatest pixel of its eight corners, or null when a corner lies behind the camera. */
export function screenBoxOfBounds(bounds, project) {
  const xs = [];
  const ys = [];
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const corner = project([x, y, z]);
        if (!corner.visible) return null;
        xs.push(corner.x);
        ys.push(corner.y);
      }
    }
  }
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

function boxesTouch(first, second) {
  return first.left <= second.right && first.right >= second.left && first.top <= second.bottom && first.bottom >= second.top;
}

/** The ids of the visible nodes whose bounds touch `rectangle` (`{ left, right, top, bottom }` in viewport pixels). */
export function nodeIdsInRectangle(controller, rectangle) {
  const project = controller.worldPointProjector();
  return controller.exportRecipe().nodes
    .filter(node => node.visible !== false && node.properties?.selectable !== false && !nodeIsOutsideLocalView(controller.viewState.localView, node.id))
    .filter(node => {
      const bounds = controller.nodeBounds(node.id);
      if (nodeIsOutsideClipRegion(controller.viewState.clipRegion, bounds)) return false;
      const box = bounds && screenBoxOfBounds(bounds, project);
      return box !== null && boxesTouch(box, rectangle);
    })
    .map(node => node.id);
}

const MARQUEE_STYLE = 'position:absolute;pointer-events:none;box-sizing:border-box;z-index:5;border:1px solid var(--studio-accent);background:color-mix(in srgb, var(--studio-accent) 14%, transparent);';

/**
 * `selectInMeshEditor(rectangle, additive)` returns true when mesh edit mode took the rectangle. The drag state is the
 * pointer state of the viewport (`startX`, `startY`, `moved`), so this keeps nothing of its own between presses.
 */
export function createBoxSelect({ documentReference, viewportElement, controller, selectInMeshEditor }) {
  let marquee = null;

  function rectangleOf(dragState, coordinates) {
    return {
      left: Math.min(dragState.startX, coordinates.x),
      right: Math.max(dragState.startX, coordinates.x),
      top: Math.min(dragState.startY, coordinates.y),
      bottom: Math.max(dragState.startY, coordinates.y),
    };
  }

  function clear() {
    marquee?.remove();
    marquee = null;
  }

  function update(dragState, coordinates) {
    if (!marquee) {
      marquee = documentReference.createElement('div');
      marquee.className = 'crucible-studio-marquee';
      marquee.style.cssText = MARQUEE_STYLE;
      viewportElement.append(marquee);
    }
    const { left, top, right, bottom } = rectangleOf(dragState, coordinates);
    Object.assign(marquee.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  }

  /** Ends the drag: selects what the rectangle holds (Shift adds to the selection) and returns true, or false for a press that never moved. */
  function finish(dragState, coordinates, { additive, cancelled }) {
    clear();
    if (!dragState.moved) return false;
    if (cancelled) return true;
    const rectangle = rectangleOf(dragState, coordinates);
    if (selectInMeshEditor?.(rectangle, additive)) return true;
    controller.selectNodes(nodeIdsInRectangle(controller, rectangle), { mode: additive ? 'add' : 'replace' });
    return true;
  }

  return { update, finish, clear };
}
