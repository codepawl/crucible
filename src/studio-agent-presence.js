// Shows an AI agent at work in the Studio viewport: a pointer with the agent's name that travels to each object the
// agent changed, the way a collaborator's cursor does in a shared document. Between edits it waits outside the
// viewport, hidden: an edit brings it flying in from the corner, and once its walk is done it flies back out.
// A thought from the host (setThought) shows in a bubble beside it, and the cursor's art follows the agent kind (setAgentKind).
import { assertAgentKind, resolveAgentMascot } from './studio-agent-mascot.js';
import { chooseNameTagPlacement, createThoughtBubble, DEFAULT_THOUGHT_BUBBLE_MODE, THOUGHT_BUBBLE_MODES } from './studio-agent-thought.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const MAXIMUM_NAME_LENGTH = 40;
const MAXIMUM_STOPS = 8;
const STOP_MILLISECONDS = 1100;
const LINGER_MILLISECONDS = 1600;
const TRAVEL_FALLBACK_MARGIN_MILLISECONDS = 40;
const DEFAULT_TRAVEL_MILLISECONDS = 360;
const DEFAULT_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
const MINIMUM_GLIDE_PIXELS = 0.5;
// How far past the viewport's lower right corner the pointer waits, so it starts and ends its flight out of sight.
const OFFSCREEN_MARGIN_PIXELS = 48;
// The flight in from the corner and back out crosses the whole viewport, so it takes longer than a hop between objects.
const ENTRY_TRAVEL_FACTOR = 2;
// Where the cursor waits for a thought that has no object to point at: pixels in from the lower right corner, and the least from the top left.
const PERCH_INSET_PIXELS = [150, 120, 40];
// Custom properties of studio-styles.js: how long and with what curve the pointer glides to a new object.
export const TRAVEL_TOKEN = '--studio-motion-travel';
export const EASE_TOKEN = '--studio-ease-out';

function parseDurationMilliseconds(text, fallback) {
  const match = /^\s*(-?\d*\.?\d+)(ms|s)\s*$/.exec(text ?? '');
  if (!match) {
    return fallback;
  }
  return Number(match[1]) * (match[2] === 's' ? 1000 : 1);
}

/** The x and y of a computed `transform` value: "none" is no offset, "matrix(a, b, c, d, x, y)" carries it last. */
function parseTranslation(transform) {
  const numbers = /^matrix\((.+)\)$/.exec(transform ?? '')?.[1].split(',').map(Number);
  return numbers?.length === 6 ? [numbers[4], numbers[5]] : [0, 0];
}

export const DEFAULT_AGENT_NAME = 'Agent';
// Brand kit accent and status colours, plus the blue of the Z axis. Each is light enough for ink text.
export const AGENT_COLORS = Object.freeze(['#fc9132', '#5fc48a', '#5ea8ff', '#ee7a6c', '#f0b34a']);

/** The colour an agent keeps for as long as it keeps its name. */
export function agentColor(name) {
  let hash = 0;
  for (const character of assertAgentName(name)) {
    hash = (hash * 158 + character.codePointAt(0)) % 9973;
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length];
}

export function assertAgentName(name) {
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAXIMUM_NAME_LENGTH) {
    throw new TypeError(`The agent name must be a string of 1 to ${MAXIMUM_NAME_LENGTH} characters, such as "Claude".`);
  }
  return name.trim();
}

function entriesById(entries) {
  return new Map((entries ?? []).map(entry => [entry.id, JSON.stringify(entry)]));
}

function changedIds(beforeEntries, afterEntries) {
  const before = entriesById(beforeEntries);
  const changed = new Set();
  for (const [id, text] of entriesById(afterEntries)) {
    if (before.get(id) !== text) {
      changed.add(id);
    }
  }
  return changed;
}

/**
 * Compares two scene recipes and lists what an edit touched.
 * `nodeIds` are the nodes of `after` that are new, changed, or use a material or geometry that changed.
 * `removedNodeIds` are the nodes of `before` that `after` no longer has. `otherChange` is true when anything else differs.
 */
export function diffRecipeNodes(before, after) {
  const changedNodes = changedIds(before.nodes, after.nodes);
  const changedMaterials = changedIds(before.materials, after.materials);
  const changedGeometries = changedIds(before.geometries, after.geometries);
  const nodeIds = (after.nodes ?? [])
    .filter(node => changedNodes.has(node.id) || changedMaterials.has(node.material) || changedGeometries.has(node.geometry))
    .map(node => node.id);
  const afterIds = new Set((after.nodes ?? []).map(node => node.id));
  const removedNodeIds = (before.nodes ?? []).map(node => node.id).filter(id => !afterIds.has(id));
  const withoutParts = recipe => JSON.stringify({ ...recipe, nodes: undefined, materials: undefined, geometries: undefined });
  const otherChange = withoutParts(before) !== withoutParts(after);
  return { nodeIds, removedNodeIds, otherChange };
}

/** One short line for the status region, such as "Claude edited hero, orb and 2 more". */
export function describeAgentEdit(name, { nodeIds, removedNodeIds, otherChange }) {
  if (nodeIds.length > 0) {
    const named = nodeIds.slice(0, 2).join(', ');
    const rest = nodeIds.length - 2;
    return rest > 0 ? `${name} edited ${named} and ${rest} more` : `${name} edited ${named}`;
  }
  if (removedNodeIds.length > 0) {
    return `${name} removed ${removedNodeIds.slice(0, 2).join(', ')}`;
  }
  return otherChange ? `${name} changed the scene look` : `${name} saved without changes`;
}

function centreOf(points) {
  const sum = points.reduce((total, point) => [total[0] + point[0], total[1] + point[1]], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}

function createPointerIcon(documentReference) {
  const icon = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const arrow = documentReference.createElementNS(SVG_NAMESPACE, 'path');
  arrow.setAttribute('d', 'M4.5 2.5L4.5 18.8L8.9 14.8L12.1 21.2L14.5 20L11.4 13.7L17.6 13.5Z');
  icon.append(arrow);
  return icon;
}

/**
 * Creates the pointer and the outline it draws. `controller` supplies `nodeOutline`, `viewportWidth` and `viewportHeight`;
 * `requestDraw` asks the Studio for a frame so the outline appears. Returns the elements to mount and the calls that drive them.
 */
export function createAgentPresence(documentReference, { controller, requestDraw, isReducedMotion = () => false }) {
  const pointer = documentReference.createElement('div');
  pointer.className = 'crucible-studio-agent-cursor';
  pointer.hidden = true;
  pointer.setAttribute('aria-hidden', 'true');
  const nameTag = documentReference.createElement('span');
  nameTag.className = 'crucible-studio-agent-name';
  const pointerIcon = createPointerIcon(documentReference);
  const artSlot = documentReference.createElement('span');
  artSlot.className = 'crucible-studio-agent-art';
  artSlot.append(pointerIcon);
  const bubble = createThoughtBubble(documentReference, {
    readMode: () => thoughtMode,
    isReducedMotion: () => prefersReducedMotion(),
    onDismissed: () => {
      if (perched && stops.length === 0) {
        leave();
      }
    },
  });
  pointer.append(artSlot, nameTag, bubble.element);

  let thoughtMode = DEFAULT_THOUGHT_BUBBLE_MODE;
  let agentKind = null;
  let mascotState = 'idle';
  // True while the cursor waits at its perch with no walk to do, so that a thought has somewhere to show.
  let perched = false;
  let named = false;
  let nameRoom = null;
  let stops = [];
  let stopIndex = 0;
  let color = AGENT_COLORS[0];
  let timer = null;
  let travelTimer = null;
  let glide = null;
  let placedX = null;
  let placedY = null;

  function activeNodeId() {
    return stops[stopIndex] ?? null;
  }

  function prefersReducedMotion() {
    return isReducedMotion() || documentReference.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  }

  function setLabel(label) {
    nameTag.textContent = label;
    named = true;
    color = agentColor(label);
    pointer.style.color = color;
    pointer.style.setProperty('--studio-agent-color', color);
    nameTag.style.background = color;
  }

  function wearMascot() {
    const art = resolveAgentMascot(agentKind, mascotState);
    if (art === null) {
      artSlot.replaceChildren(pointerIcon);
      delete pointer.dataset.mascot;
      placeAttachments();
      return;
    }
    let picture = art.build?.(documentReference);
    if (!picture) {
      picture = documentReference.createElement('img');
      picture.setAttribute('src', art.url);
      picture.setAttribute('alt', '');
      picture.setAttribute('draggable', 'false');
    }
    artSlot.replaceChildren(picture);
    pointer.dataset.mascot = agentKind;
    placeAttachments();
  }

  // The name tag and the bubble keep inside the viewport: each goes to the side of the tip that has room.
  function placeAttachments() {
    if (placedX === null) {
      return;
    }
    const tag = chooseNameTagPlacement(placedX, controller.viewportWidth, pointer.dataset.mascot !== undefined);
    if (pointer.dataset.nameSide !== tag.side) {
      pointer.dataset.nameSide = tag.side;
    }
    if (nameRoom !== tag.maximumWidth) {
      nameRoom = tag.maximumWidth;
      pointer.style.setProperty('--studio-agent-name-room', `${nameRoom}px`);
    }
    if (!bubble.element.hidden) {
      bubble.place([placedX, placedY], controller.viewportWidth, controller.viewportHeight);
    }
  }

  function endTravel() {
    clearTimeout(travelTimer);
    travelTimer = null;
    if (glide) {
      const finishedGlide = glide;
      glide = null;
      finishedGlide.onfinish = null;
      finishedGlide.oncancel = null;
      finishedGlide.cancel();
    }
    delete pointer.dataset.travelling;
  }

  function readTokens() {
    const view = documentReference.defaultView;
    const style = view?.getComputedStyle?.(pointer);
    // A missing or unreadable token must not play a glide for someone who asked for reduced motion.
    const reducedMotion = isReducedMotion() || view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    return {
      duration: reducedMotion ? 0 : parseDurationMilliseconds(style?.getPropertyValue(TRAVEL_TOKEN), DEFAULT_TRAVEL_MILLISECONDS),
      easing: style?.getPropertyValue(EASE_TOKEN)?.trim() || DEFAULT_EASING,
      transform: style?.transform,
    };
  }

  // Where the pointer is on screen right now: its glued place plus the offset the running glide has left.
  function visiblePosition(transform) {
    const [glideX, glideY] = parseTranslation(transform);
    return [placedX + glideX, placedY + glideY];
  }

  // A travel is a transform animation that starts at the offset between where the pointer stood and the new target and
  // runs to zero. The translate that glues the pointer to its object keeps following the camera underneath it, so the
  // pointer lands on a moving object exactly instead of chasing it, and a new target starts from the visible position.
  // Where the pointer waits while hidden: just past the lower right corner of the viewport.
  function offscreenPoint() {
    return [controller.viewportWidth + OFFSCREEN_MARGIN_PIXELS, controller.viewportHeight + OFFSCREEN_MARGIN_PIXELS];
  }

  function beginGlide(fromX, fromY, { duration, easing }) {
    const offsetX = fromX - placedX;
    const offsetY = fromY - placedY;
    endTravel();
    if (duration <= 0 || typeof pointer.animate !== 'function' || Math.hypot(offsetX, offsetY) < MINIMUM_GLIDE_PIXELS) {
      return;
    }
    glide = pointer.animate(
      [{ transform: `translate(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px)` }, { transform: 'translate(0px, 0px)' }],
      { duration, easing },
    );
    glide.onfinish = endTravel;
    glide.oncancel = endTravel;
    pointer.dataset.travelling = 'true';
    // The timer outlives the glide by a frame or two, so the animation events normally end a travel first.
    travelTimer = setTimeout(endTravel, duration + TRAVEL_FALLBACK_MARGIN_MILLISECONDS);
  }

  // The pointer is glued to its object by the compositor-run translate property from two pixel values, with no
  // transition: the camera moves it every frame and it never trails.
  function place() {
    const nodeId = activeNodeId();
    const outline = nodeId ? controller.nodeOutline(nodeId) : null;
    if (!outline) {
      placeAttachments();
      return null;
    }
    const centre = centreOf(outline);
    glueTo(centre[0], centre[1]);
    placeAttachments();
    return outline;
  }

  function glueTo(pointX, pointY) {
    const x = Number(pointX.toFixed(1));
    const y = Number(pointY.toFixed(1));
    if (x !== placedX || y !== placedY) {
      pointer.style.setProperty('--studio-agent-x', `${x}px`);
      pointer.style.setProperty('--studio-agent-y', `${y}px`);
      placedX = x;
      placedY = y;
    }
  }

  function perchPoint() {
    return [Math.max(controller.viewportWidth - PERCH_INSET_PIXELS[0], PERCH_INSET_PIXELS[2]), Math.max(controller.viewportHeight - PERCH_INSET_PIXELS[1], PERCH_INSET_PIXELS[2])];
  }

  // A thought arrives with no edit to point at: the cursor flies in from its corner and waits at the perch.
  function perch() {
    if (!pointer.hidden || stops.length > 0) {
      return;
    }
    const tokens = readTokens();
    const [fromX, fromY] = offscreenPoint();
    if (!named) {
      setLabel(DEFAULT_AGENT_NAME);
    }
    glueTo(...perchPoint());
    pointer.dataset.nodeId = '';
    pointer.hidden = false;
    perched = true;
    beginGlide(fromX, fromY, { ...tokens, duration: tokens.duration * ENTRY_TRAVEL_FACTOR });
  }

  // The walk is over but the agent is still thinking: the cursor goes back to its perch instead of leaving.
  function returnToPerch() {
    const tokens = readTokens();
    const origin = visiblePosition(tokens.transform);
    stops = [];
    stopIndex = 0;
    glueTo(...perchPoint());
    pointer.dataset.nodeId = '';
    perched = true;
    beginGlide(origin[0], origin[1], tokens);
    requestDraw();
  }

  // The end of a walk: the outline goes at once and the pointer flies back out of the viewport before it hides.
  function leave() {
    clearTimeout(timer);
    timer = null;
    if (bubble.live && !pointer.hidden && placedX !== null) {
      returnToPerch();
      return;
    }
    const tokens = readTokens();
    const duration = tokens.duration * ENTRY_TRAVEL_FACTOR;
    if (pointer.hidden || duration <= 0 || typeof pointer.animate !== 'function' || placedX === null) {
      finish();
      return;
    }
    const origin = visiblePosition(tokens.transform);
    perched = false;
    stops = [];
    stopIndex = 0;
    endTravel();
    requestDraw();
    const [exitX, exitY] = offscreenPoint();
    glide = pointer.animate(
      [
        { transform: `translate(${(origin[0] - placedX).toFixed(1)}px, ${(origin[1] - placedY).toFixed(1)}px)` },
        { transform: `translate(${(exitX - placedX).toFixed(1)}px, ${(exitY - placedY).toFixed(1)}px)` },
      ],
      { duration, easing: tokens.easing, fill: 'forwards' },
    );
    glide.onfinish = finish;
    glide.oncancel = finish;
    pointer.dataset.travelling = 'true';
    travelTimer = setTimeout(finish, duration + TRAVEL_FALLBACK_MARGIN_MILLISECONDS);
  }

  function finish() {
    clearTimeout(timer);
    timer = null;
    perched = false;
    stops = [];
    stopIndex = 0;
    endTravel();
    placedX = null;
    placedY = null;
    pointer.hidden = true;
    pointer.dataset.nodeId = '';
    requestDraw();
  }

  function goToStop(index) {
    perched = false;
    stopIndex = index;
    const previousNodeId = pointer.dataset.nodeId;
    pointer.dataset.nodeId = activeNodeId();
    // A pointer that is already on screen travels to a new object from where it stands; a hidden one flies in from its
    // place outside the viewport, and a stop on the object it is already on has nowhere to travel.
    const enters = pointer.hidden;
    const travels = enters || previousNodeId !== activeNodeId();
    const tokens = travels ? readTokens() : null;
    const origin = travels && !enters ? visiblePosition(tokens.transform) : offscreenPoint();
    pointer.hidden = place() === null;
    if (pointer.hidden) {
      endTravel();
    }
    if (travels && !pointer.hidden) {
      beginGlide(origin[0], origin[1], enters ? { ...tokens, duration: tokens.duration * ENTRY_TRAVEL_FACTOR } : tokens);
    }
    requestDraw();
    const isLast = index >= stops.length - 1;
    timer = setTimeout(() => (isLast ? leave() : goToStop(index + 1)), isLast ? LINGER_MILLISECONDS : STOP_MILLISECONDS);
  }

  return {
    element: pointer,
    get activeNodeId() {
      return activeNodeId();
    },
    get color() {
      return color;
    },
    /** Called on every Studio frame: keeps the pointer on its object while the camera moves and returns the outline to draw. */
    place,
    /** Walks the pointer over `nodeIds` in order, under `name`. A new call replaces a walk in progress. */
    show({ name, nodeIds }) {
      const label = assertAgentName(name);
      if (!Array.isArray(nodeIds) || nodeIds.some(nodeId => typeof nodeId !== 'string' || nodeId === '')) {
        throw new TypeError('nodeIds must be an array of node id strings.');
      }
      clearTimeout(timer);
      stops = [];
      stopIndex = 0;
      setLabel(label);
      // The outline of a node costs a pass over its parts, so the search ends at the stops the pointer will visit (#2842).
      for (const nodeId of nodeIds) {
        if (stops.length >= MAXIMUM_STOPS) {
          break;
        }
        if (controller.nodeOutline(nodeId) !== null) {
          stops.push(nodeId);
        }
      }
      if (stops.length > 0) {
        goToStop(0);
      } else if (!(perched && bubble.live)) {
        finish();
      }
      return stops.length;
    },
    /**
     * Shows what the agent is thinking beside the cursor. `text` is the running thought (it replaces the last one) and
     * `state` is thinking, working, done or idle; `name` optionally names the agent. A cursor with no edit to point at
     * flies in and waits while the bubble shows. Returns true when a bubble is showing.
     */
    setThought({ text = '', state = 'thinking', name } = {}) {
      if (typeof text !== 'string') {
        throw new TypeError('The thought text must be a string, such as "Checking the lights".');
      }
      const showing = bubble.setThought({ text, state });
      if (name !== undefined) {
        setLabel(assertAgentName(name));
      }
      if (state !== mascotState) {
        mascotState = state;
        wearMascot();
      }
      if (showing) {
        perch();
        placeAttachments();
      }
      return showing;
    },
    /** Names the agent that drives the cursor, such as "claude-code", so the cursor wears its art. Null or an id without art gives the pointer. */
    setAgentKind(kind) {
      agentKind = kind === null || kind === undefined ? null : assertAgentKind(kind);
      wearMascot();
      return resolveAgentMascot(agentKind) !== null;
    },
    /** How much the bubble says: partial, verbose or off. */
    setThoughtMode(mode) {
      if (!THOUGHT_BUBBLE_MODES.includes(mode)) {
        throw new TypeError(`The thought bubble mode must be one of ${THOUGHT_BUBBLE_MODES.join(', ')}, not ${JSON.stringify(mode)}.`);
      }
      thoughtMode = mode;
      if (mode === 'off') {
        bubble.hide();
        if (perched && stops.length === 0) {
          leave();
        }
      } else {
        bubble.refresh();
        placeAttachments();
      }
    },
    get thoughtVisible() {
      return !bubble.element.hidden;
    },
    hide() {
      bubble.hide();
      finish();
    },
    dispose() {
      clearTimeout(timer);
      bubble.dispose();
      endTravel();
    },
  };
}

/**
 * The calls a desktop shell makes on the Studio handle to drive the cursor beyond an edit, next to `showAgentEdit`:
 * `setAgentThought({ text, state, name })` pushes the thought (a cursor that is switched off in Settings ignores it) and
 * `setAgentKind(kind)` names the agent whose art the cursor wears.
 */
export function createAgentCursorHandle({ presence, isCursorVisible }) {
  return {
    setAgentThought: thought => (isCursorVisible() ? presence.setThought(thought) : false),
    setAgentKind: kind => presence.setAgentKind(kind),
  };
}
