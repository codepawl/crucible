// Shows an AI agent at work in the Studio viewport: a pointer with the agent's name that travels to each object the
// agent changed, the way a collaborator's cursor does in a shared document. Between edits it waits outside the
// viewport, hidden: an edit brings it flying in from the corner, and once its walk is done it flies back out.
// A thought from the host (setThought) grows the label that hangs from the pointer, "[mascot] Name", to hold it, and the
// mascot in that label follows the agent kind (setAgentKind). While a thought shows, the cursor rests where the agent works.
import { assertAgentKind, hasOwnAgentMascot, resolveAgentMascot } from './studio-agent-mascot.js';
import { chooseLabelPlacement, createThoughtBody, DEFAULT_THOUGHT_BUBBLE_MODE, DISMISS_BUTTON_PIXELS, labelSizeFor, MAXIMUM_NAME_ONLY_WIDTH_PIXELS, THOUGHT_BUBBLE_MODES, THOUGHT_GAP_PIXELS, THOUGHT_LINE_PIXELS, THOUGHT_PADDING_PIXELS, THOUGHT_STATES } from './studio-agent-thought.js';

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
// Where the cursor waits for a thought when nothing is on screen: pixels in from the lower right corner, and the least from the top left.
const PERCH_INSET_PIXELS = [150, 120, 40];
// A cursor that waits beside an object keeps this far outside its bounds, and at least this far inside the viewport.
const PERCH_CLEARANCE_PIXELS = 16;
const PERCH_EDGE_PIXELS = 40;
const MAXIMUM_PERCH_NODES = 24;
const PERCH_CACHE_MILLISECONDS = 100;
// The cursor flies to a named object at most once in this time; a later target replaces the one that waits.
export const FLIGHT_INTERVAL_MILLISECONDS = 600;
// A box of three dots under the name: the gap and one line of box.
const EMPTY_THOUGHT_EXTRA_PIXELS = THOUGHT_GAP_PIXELS + THOUGHT_LINE_PIXELS + THOUGHT_PADDING_PIXELS;
// After a press in the viewport the thought box stays away until the pointer has been still this long.
export const THOUGHT_RETURN_MILLISECONDS = 2000;
// Fired on the Studio root (bubbles) when the person hides the agent cursor with its x, so an embedding app can mirror its own toggle.
export const AGENT_CURSOR_DISMISSED_EVENT = 'crucible-studio-agent-cursor-dismissed';
const DISMISS_ICON_PATH = 'M1 1L7 7M7 1L1 7';
const HOP_KEYFRAMES = [{ transform: 'translateY(0)' }, { transform: 'translateY(-4px)', offset: 0.4 }, { transform: 'translateY(0)' }];
const SQUASH_KEYFRAMES = [{ transform: 'scale(1.08, 0.88)' }, { transform: 'scale(0.97, 1.04)', offset: 0.6 }, { transform: 'scale(1)' }];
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

function boundsOf(outlines) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const outline of outlines) {
    for (const [pointX, pointY] of outline) {
      bounds.left = Math.min(bounds.left, pointX);
      bounds.top = Math.min(bounds.top, pointY);
      bounds.right = Math.max(bounds.right, pointX);
      bounds.bottom = Math.max(bounds.bottom, pointY);
    }
  }
  return bounds.left <= bounds.right ? bounds : null;
}

/** The part of `bounds` that is inside a viewport of this size, or null when none of it is. */
function clipToViewport(bounds, viewportWidth, viewportHeight) {
  if (bounds === null) {
    return null;
  }
  const clipped = {
    left: Math.max(bounds.left, 0),
    top: Math.max(bounds.top, 0),
    right: Math.min(bounds.right, viewportWidth),
    bottom: Math.min(bounds.bottom, viewportHeight),
  };
  return clipped.left < clipped.right && clipped.top < clipped.bottom ? clipped : null;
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
export function createAgentPresence(documentReference, { controller, requestDraw, isReducedMotion = () => false, onDismiss = () => {} }) {
  const pointer = documentReference.createElement('div');
  pointer.className = 'crucible-studio-agent-cursor';
  pointer.hidden = true;
  const nameTag = documentReference.createElement('span');
  nameTag.className = 'crucible-studio-agent-name';
  const markSlot = documentReference.createElement('span');
  markSlot.className = 'crucible-studio-agent-mark';
  markSlot.hidden = true;
  const head = documentReference.createElement('span');
  head.className = 'crucible-studio-agent-head';
  head.append(markSlot, nameTag);
  // The cursor is decoration for assistive technology (the status region says what changed), so its parts are hidden one by one:
  // the x that dismisses it is focusable and must not sit inside a hidden parent.
  head.setAttribute('aria-hidden', 'true');
  const dismissButton = documentReference.createElement('button');
  dismissButton.className = 'crucible-studio-agent-dismiss';
  dismissButton.setAttribute('type', 'button');
  dismissButton.setAttribute('aria-label', 'Hide agent cursor');
  const dismissIcon = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  dismissIcon.setAttribute('viewBox', '0 0 8 8');
  dismissIcon.setAttribute('aria-hidden', 'true');
  const dismissPath = documentReference.createElementNS(SVG_NAMESPACE, 'path');
  dismissPath.setAttribute('d', DISMISS_ICON_PATH);
  dismissIcon.append(dismissPath);
  dismissButton.append(dismissIcon);
  const thoughtBody = createThoughtBody(documentReference, {
    readMode: () => thoughtMode,
    isReducedMotion: () => prefersReducedMotion(),
    onDismissed: () => {
      if (resting && timer === null) {
        leave();
      }
    },
    onChange: () => placeAttachments(),
  });
  // Two calm parts hang from the pointer: the name label with the mascot, and the thought box under it while there is one.
  const label = documentReference.createElement('div');
  label.className = 'crucible-studio-agent-label';
  label.append(head, dismissButton);
  thoughtBody.element.setAttribute('aria-hidden', 'true');
  pointer.append(createPointerIcon(documentReference), label, thoughtBody.element);

  let thoughtMode = DEFAULT_THOUGHT_BUBBLE_MODE;
  let agentKind = null;
  let mascotState = 'idle';
  // True from the person's dismiss until the next run starts (a thinking state after a done or idle one).
  let dismissed = false;
  let releaseTimer = null;
  // True while a thought holds the cursor on screen with no walk to do: at the object it last worked on, or at a perch.
  let resting = false;
  let named = false;
  let nameLength = 0;
  let labelRoom = null;
  let perchCache = null;
  let lastFlightAt = Number.NEGATIVE_INFINITY;
  let queuedNodeId = null;
  let flightTimer = null;
  let leaving = false;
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
    nameLength = label.length;
    named = true;
    color = agentColor(label);
    pointer.style.color = color;
    pointer.style.setProperty('--studio-agent-color', color);
  }

  // The mascot sits in front of the name at label size; an agent without art of its own wears the default mascot.
  function wearMascot() {
    const art = resolveAgentMascot(agentKind, mascotState);
    if (art === null) {
      // Safety path: a host replaced the default mascot with something that has no picture.
      markSlot.replaceChildren();
      markSlot.hidden = true;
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
    markSlot.replaceChildren(picture);
    markSlot.hidden = false;
    // The state class drives the mascot's loop; with reduced motion no class is added, so nothing loops.
    markSlot.className = prefersReducedMotion() ? 'crucible-studio-agent-mark' : `crucible-studio-agent-mark is-${mascotState}`;
    placeAttachments();
  }

  // The whole label goes to one side of the tip that has room, clear of the object the cursor points at.
  function placeAttachments(outline) {
    if (placedX === null) {
      return;
    }
    const showsThought = !thoughtBody.element.hidden;
    const showsText = showsThought && thoughtBody.element.dataset.empty === 'false';
    const size = { ...labelSizeFor({ mode: showsText ? thoughtBody.element.dataset.mode : null, nameLength, hasMark: !markSlot.hidden }) };
    if (showsThought && !showsText) {
      size.height += EMPTY_THOUGHT_EXTRA_PIXELS;
    }
    // The x that dismisses the cursor hangs outside the label's trailing edge, so the group keeps room for it.
    size.width += DISMISS_BUTTON_PIXELS;
    const placement = chooseLabelPlacement([placedX, placedY], controller.viewportWidth, controller.viewportHeight, { ...size, avoid: avoidBounds(outline) });
    setDataset(pointer, 'labelSide', placement.horizontal);
    setDataset(pointer, 'labelVertical', placement.vertical);
    // Only a line of words fixes the label's room. With no words (name only, or the dots) the label keeps its natural width, so a narrow box never squeezes the name.
    const roomForLabel = showsText ? placement.maximumWidth : Math.min(MAXIMUM_NAME_ONLY_WIDTH_PIXELS + DISMISS_BUTTON_PIXELS, placement.availableWidth);
    const room = Math.max(0, roomForLabel - DISMISS_BUTTON_PIXELS);
    if (labelRoom !== room) {
      labelRoom = room;
      pointer.style.setProperty('--studio-agent-label-room', `${labelRoom}px`);
    }
  }

  // One small one-shot on the mascot: the hop on hover, the squash on arrival. Never under reduced motion.
  function playMascotOnce(keyframes, duration) {
    if (markSlot.hidden || prefersReducedMotion() || typeof markSlot.animate !== 'function') {
      return;
    }
    markSlot.animate(keyframes, { duration, easing: DEFAULT_EASING });
  }

  function isPointerOver(element, event) {
    const box = element.getBoundingClientRect?.();
    return Boolean(box) && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
  }

  // The cursor never takes pointer events (viewport drags pass through it), so hover is read from the viewport's own pointer
  // moves with a passive listener that only compares rectangles.
  let hoverHost = null;
  let hovering = false;
  function onHostPointerMove(event) {
    if (pointer.hidden) {
      return;
    }
    if (thoughtBody.suppressed) {
      armThoughtReturn();
    }
    // The x counts as part of the group, so the pointer can travel from the label to it without the x going away.
    const over = isPointerOver(label, event) || isPointerOver(dismissButton, event) || (!thoughtBody.element.hidden && isPointerOver(thoughtBody.element, event));
    if (over && !hovering) {
      playMascotOnce(HOP_KEYFRAMES, 320);
    }
    if (over !== hovering) {
      setDataset(pointer, 'hover', over ? 'true' : null);
    }
    hovering = over;
  }

  // A press in the viewport means the person is editing: the thought box goes at once and only the small label stays.
  function onHostPointerDown() {
    if (pointer.hidden) {
      return;
    }
    thoughtBody.suppress();
    armThoughtReturn();
  }

  function armThoughtReturn() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      thoughtBody.release();
    }, THOUGHT_RETURN_MILLISECONDS);
  }

  function watchHover() {
    const host = pointer.parentElement;
    if (!host || host === hoverHost || typeof host.addEventListener !== 'function') {
      return;
    }
    unwatchHover();
    host.addEventListener('pointermove', onHostPointerMove, { passive: true });
    host.addEventListener('pointerdown', onHostPointerDown, { passive: true, capture: true });
    hoverHost = host;
  }

  function unwatchHover() {
    hoverHost?.removeEventListener?.('pointermove', onHostPointerMove);
    hoverHost?.removeEventListener?.('pointerdown', onHostPointerDown, { capture: true });
    hoverHost = null;
  }

  function dismiss() {
    if (dismissed) {
      return;
    }
    dismissed = true;
    clearTimeout(releaseTimer);
    releaseTimer = null;
    hovering = false;
    setDataset(pointer, 'hover', null);
    thoughtBody.hide();
    finish();
    onDismiss();
  }

  dismissButton.addEventListener?.('click', dismiss);

  function setDataset(element, key, value) {
    if (value === null) {
      delete element.dataset[key];
    } else if (element.dataset[key] !== value) {
      element.dataset[key] = value;
    }
  }

  // The on-screen bounds of what the cursor points at, so that the label does not cover it.
  function avoidBounds(knownOutline) {
    const nodeId = activeNodeId();
    if (nodeId !== null) {
      const outline = knownOutline === undefined ? controller.nodeOutline(nodeId) : knownOutline;
      return outline ? clipToViewport(boundsOf([outline]), controller.viewportWidth, controller.viewportHeight) : null;
    }
    return resting ? perchTarget().bounds : null;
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
    glide.onfinish = () => {
      endTravel();
      playMascotOnce(SQUASH_KEYFRAMES, 120);
    };
    glide.oncancel = endTravel;
    pointer.dataset.travelling = 'true';
    // The timer outlives the glide by a frame or two, so the animation events normally end a travel first.
    travelTimer = setTimeout(endTravel, duration + TRAVEL_FALLBACK_MARGIN_MILLISECONDS);
  }

  // The pointer is glued to its object by the compositor-run translate property from two pixel values, with no
  // transition: the camera moves it every frame and it never trails.
  function place() {
    watchHover();
    const nodeId = activeNodeId();
    const outline = nodeId ? controller.nodeOutline(nodeId) : null;
    if (!outline) {
      if (resting && nodeId === null && !pointer.hidden) {
        glueTo(...perchTarget().point);
      }
      placeAttachments(null);
      return null;
    }
    const centre = centreOf(outline);
    glueTo(centre[0], centre[1]);
    placeAttachments(outline);
    // A cursor that rests at the object it edited no longer outlines it.
    return resting ? null : outline;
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

  function nodeOutlines(nodeIds) {
    const outlines = [];
    for (const nodeId of nodeIds.slice(0, MAXIMUM_PERCH_NODES)) {
      const outline = controller.nodeOutline(nodeId);
      if (outline) {
        outlines.push(outline);
      }
    }
    return outlines;
  }

  function sceneNodeIds() {
    return (controller.scene?.exportRecipe?.().nodes ?? []).map(node => node.id);
  }

  // Beside the selected object, or with no selection beside the scene's content, or in the corner when none is on screen:
  // the cursor's tip is a little outside the bounds so that neither it nor its label covers the object's centre.
  function perchTarget() {
    const now = Date.now();
    if (perchCache !== null && now - perchCache.at < PERCH_CACHE_MILLISECONDS && perchCache.width === controller.viewportWidth && perchCache.height === controller.viewportHeight) {
      return perchCache.target;
    }
    const width = controller.viewportWidth;
    const height = controller.viewportHeight;
    const selected = controller.selectedNodeIds ?? [];
    let bounds = clipToViewport(boundsOf(nodeOutlines(selected)), width, height);
    if (bounds === null) {
      bounds = clipToViewport(boundsOf(nodeOutlines(sceneNodeIds())), width, height);
    }
    let target = { point: perchPoint(), bounds: null };
    if (bounds !== null) {
      const room = width - bounds.right - PERCH_CLEARANCE_PIXELS;
      const sideX = room >= width / 4 ? bounds.right + PERCH_CLEARANCE_PIXELS : bounds.left - PERCH_CLEARANCE_PIXELS;
      const pointX = Math.min(Math.max(sideX, PERCH_EDGE_PIXELS), width - PERCH_EDGE_PIXELS);
      const pointY = Math.min(Math.max(bounds.top + PERCH_CLEARANCE_PIXELS, PERCH_EDGE_PIXELS), height - PERCH_EDGE_PIXELS);
      target = { point: [pointX, pointY], bounds };
    }
    perchCache = { at: now, width, height, target };
    return target;
  }

  // A thought arrives with no edit to point at: the cursor flies in from its corner and waits at its perch.
  function perch() {
    // A cursor still flying out would hide with the new thought inside it, so it is cleared and flies in again.
    if (leaving) {
      finish();
    }
    if (!pointer.hidden || stops.length > 0) {
      return;
    }
    const tokens = readTokens();
    const [fromX, fromY] = offscreenPoint();
    if (!named) {
      setLabel(DEFAULT_AGENT_NAME);
    }
    perchCache = null;
    glueTo(...perchTarget().point);
    pointer.dataset.nodeId = '';
    pointer.hidden = false;
    resting = true;
    beginGlide(fromX, fromY, { ...tokens, duration: tokens.duration * ENTRY_TRAVEL_FACTOR });
  }

  // The cursor goes to a named object for the thought and stays there: from where it stands, or in from the corner.
  function restAt(nodeId) {
    clearTimeout(timer);
    timer = null;
    if (!named) {
      setLabel(DEFAULT_AGENT_NAME);
    }
    stops = [nodeId];
    arriveAt(0);
    resting = !pointer.hidden;
    if (pointer.hidden) {
      stops = [];
    }
  }

  function nodeExists(nodeId) {
    return typeof nodeId === 'string' && nodeId !== '' && sceneNodeIds().includes(nodeId);
  }

  function flyTo(nodeId) {
    lastFlightAt = Date.now();
    restAt(nodeId);
  }

  // Flights are spaced: a target that arrives too soon waits for its turn and a later one replaces it.
  function requestFlight(nodeId) {
    if (timer !== null) {
      return;
    }
    if (activeNodeId() === nodeId && !pointer.hidden) {
      clearFlight();
      return;
    }
    const wait = FLIGHT_INTERVAL_MILLISECONDS - (Date.now() - lastFlightAt);
    if (wait <= 0 || prefersReducedMotion()) {
      clearFlight();
      flyTo(nodeId);
      return;
    }
    queuedNodeId = nodeId;
    if (flightTimer === null) {
      flightTimer = setTimeout(() => {
        const queued = queuedNodeId;
        flightTimer = null;
        queuedNodeId = null;
        if (queued !== null && timer === null) {
          flyTo(queued);
        }
      }, wait);
    }
  }

  function clearFlight() {
    clearTimeout(flightTimer);
    flightTimer = null;
    queuedNodeId = null;
  }

  // The end of a walk: the outline goes at once and the pointer flies back out of the viewport before it hides.
  function leave() {
    clearTimeout(timer);
    timer = null;
    clearFlight();
    const tokens = readTokens();
    const duration = tokens.duration * ENTRY_TRAVEL_FACTOR;
    if (pointer.hidden || duration <= 0 || typeof pointer.animate !== 'function' || placedX === null) {
      finish();
      return;
    }
    const origin = visiblePosition(tokens.transform);
    resting = false;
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
    leaving = true;
    pointer.dataset.travelling = 'true';
    travelTimer = setTimeout(finish, duration + TRAVEL_FALLBACK_MARGIN_MILLISECONDS);
  }

  function finish() {
    leaving = false;
    clearTimeout(timer);
    timer = null;
    clearFlight();
    resting = false;
    stops = [];
    stopIndex = 0;
    endTravel();
    placedX = null;
    placedY = null;
    hovering = false;
    setDataset(pointer, 'hover', null);
    pointer.hidden = true;
    pointer.dataset.nodeId = '';
    requestDraw();
  }

  function arriveAt(index) {
    resting = false;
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
  }

  // The walk is over: a cursor whose thought still shows stays at the last object it edited, otherwise it flies out.
  function walkEnded() {
    timer = null;
    if (thoughtBody.live && !pointer.hidden) {
      resting = true;
      placeAttachments();
      requestDraw();
      return;
    }
    leave();
  }

  function goToStop(index) {
    arriveAt(index);
    const isLast = index >= stops.length - 1;
    timer = setTimeout(() => (isLast ? walkEnded() : goToStop(index + 1)), isLast ? LINGER_MILLISECONDS : STOP_MILLISECONDS);
  }

  wearMascot();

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
      const agentName = assertAgentName(name);
      if (!Array.isArray(nodeIds) || nodeIds.some(nodeId => typeof nodeId !== 'string' || nodeId === '')) {
        throw new TypeError('nodeIds must be an array of node id strings.');
      }
      // A dismissed cursor stays away for the rest of the run; an edit after the run has ended brings it back.
      if (dismissed && (mascotState === 'done' || mascotState === 'idle')) {
        dismissed = false;
      }
      if (dismissed) {
        return 0;
      }
      clearTimeout(timer);
      timer = null;
      const walk = [];
      setLabel(agentName);
      // The outline of a node costs a pass over its parts, so the search ends at the stops the pointer will visit (#2842).
      for (const nodeId of nodeIds) {
        if (walk.length >= MAXIMUM_STOPS) {
          break;
        }
        if (controller.nodeOutline(nodeId) !== null) {
          walk.push(nodeId);
        }
      }
      if (walk.length > 0) {
        clearFlight();
        stops = walk;
        goToStop(0);
      } else if (!resting) {
        finish();
      }
      return walk.length;
    },
    /**
     * Shows what the agent is thinking beside the cursor. `text` is the running thought (it replaces the last one) and
     * `state` is thinking, working, done or idle; `name` optionally names the agent; `nodeId` optionally names a scene
     * object to fly to (any other value is ignored). A cursor with no edit to point at flies in and waits while the thought
     * shows. Returns true when a thought is showing.
     */
    setThought({ text = '', state = 'thinking', name, nodeId } = {}) {
      if (typeof text !== 'string') {
        throw new TypeError('The thought text must be a string, such as "Checking the lights".');
      }
      if (!THOUGHT_STATES.includes(state)) {
        throw new TypeError(`The thought state must be one of ${THOUGHT_STATES.join(', ')}, not ${JSON.stringify(state)}.`);
      }
      // The next run (thinking after a done or idle state) ends a dismissal; the rest of this run stays hidden.
      if (dismissed && state === 'thinking' && (mascotState === 'done' || mascotState === 'idle')) {
        dismissed = false;
      }
      if (name !== undefined) {
        assertAgentName(name);
      }
      if (dismissed) {
        mascotState = state;
        wearMascot();
        return false;
      }
      const showing = thoughtBody.setThought({ text, state });
      if (name !== undefined) {
        setLabel(assertAgentName(name));
      }
      if (state !== mascotState) {
        mascotState = state;
        wearMascot();
      }
      if (showing) {
        perch();
        if (nodeExists(nodeId)) {
          requestFlight(nodeId);
        }
        placeAttachments();
      }
      return showing;
    },
    /** Names the agent that drives the cursor, such as "claude-code", so the label wears its art. Null or an id without art of its own wears the default mascot, and the call returns true only when the id has art of its own. */
    setAgentKind(kind) {
      agentKind = kind === null || kind === undefined ? null : assertAgentKind(kind);
      wearMascot();
      return hasOwnAgentMascot(agentKind);
    },
    /** How much the bubble says: partial, verbose or off. */
    setThoughtMode(mode) {
      if (!THOUGHT_BUBBLE_MODES.includes(mode)) {
        throw new TypeError(`The thought bubble mode must be one of ${THOUGHT_BUBBLE_MODES.join(', ')}, not ${JSON.stringify(mode)}.`);
      }
      thoughtMode = mode;
      if (mode === 'off') {
        thoughtBody.hide();
        if (resting && timer === null) {
          leave();
        }
      } else {
        thoughtBody.refresh();
        placeAttachments();
      }
    },
    get thoughtVisible() {
      return !thoughtBody.element.hidden;
    },
    /** Hides the pointer, its label and the thought until the next run starts, as the x on the label does. Calls `onDismiss`. */
    dismiss,
    get dismissed() {
      return dismissed;
    },
    hide() {
      clearTimeout(releaseTimer);
      releaseTimer = null;
      thoughtBody.hide();
      finish();
    },
    dispose() {
      clearTimeout(timer);
      clearTimeout(releaseTimer);
      clearFlight();
      thoughtBody.dispose();
      unwatchHover();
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
