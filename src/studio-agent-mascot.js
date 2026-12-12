import { CRUCIBLE_MARK_LAYERS, CRUCIBLE_MARK_VIEW_BOX } from './studio-brand-mark.js';
// The art of an agent cursor. The host names which agent is driving (`claude-code`, `codex` and so on); this registry
// maps that id to the picture the cursor wears. An id without art keeps the plain pointer, so a host can name any agent.
// Art is page-owned: an image URL of the page's own assets, an inline SVG string (shown through an image element, so it
// can run no script and load nothing), or a function that builds an SVG element from the page's own code.

export const AGENT_MASCOT_STATES = Object.freeze(['idle', 'thinking', 'working', 'done']);
const AGENT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const MAXIMUM_INLINE_SVG_LENGTH = 20000;
// Same-origin paths and inline images only: a remote address would let a model-chosen string load from anywhere.
const OWN_ASSET_URL = /^(?:data:image\/(?:svg\+xml|png|webp|gif)[;,]|(?![a-z][a-z0-9+.-]*:|\/\/)[^\s]+$)/i;

const mascotsByKind = new Map();

export function assertAgentKind(kind) {
  if (typeof kind !== 'string' || !AGENT_KIND_PATTERN.test(kind)) {
    throw new TypeError('The agent kind must be a short lowercase id such as "claude-code" (letters, digits and hyphens, 1 to 32 characters).');
  }
  return kind;
}

function normalizeArt(art, where) {
  if (!art || typeof art !== 'object') {
    throw new TypeError(`${where} must be an object with one of url, svg or build.`);
  }
  const given = ['url', 'svg', 'build'].filter(key => art[key] !== undefined);
  if (given.length !== 1) {
    throw new TypeError(`${where} must set exactly one of url, svg or build.`);
  }
  if (art.url !== undefined) {
    if (typeof art.url !== 'string' || !OWN_ASSET_URL.test(art.url)) {
      throw new TypeError(`${where}.url must be a path of the page's own assets or a data:image URL, not a remote address.`);
    }
    return Object.freeze({ url: art.url });
  }
  if (art.svg !== undefined) {
    if (typeof art.svg !== 'string' || !art.svg.trimStart().startsWith('<svg') || art.svg.length > MAXIMUM_INLINE_SVG_LENGTH) {
      throw new TypeError(`${where}.svg must be an inline <svg> string of at most ${MAXIMUM_INLINE_SVG_LENGTH} characters.`);
    }
    return Object.freeze({ url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(art.svg)}` });
  }
  if (typeof art.build !== 'function') {
    throw new TypeError(`${where}.build must be a function that takes a document and returns an SVG element.`);
  }
  return Object.freeze({ build: art.build });
}

/**
 * Registers the cursor art of one agent. `art` is the picture for every state; `frames` optionally overrides it per state
 * (`idle`, `thinking`, `working`, `done`). Each picture sets exactly one of `url`, `svg` or `build`. Draw it with the tip
 * of the pointing hand at the top left corner, because the name tag and the thought bubble sit from there.
 */
export function registerAgentMascot(kind, { art, frames = {} } = {}) {
  assertAgentKind(kind);
  const base = art === undefined ? null : normalizeArt(art, 'art');
  const unknownState = Object.keys(frames).find(state => !AGENT_MASCOT_STATES.includes(state));
  if (unknownState !== undefined) {
    throw new TypeError(`frames has no state "${unknownState}". Use ${AGENT_MASCOT_STATES.join(', ')}.`);
  }
  const framesByState = Object.fromEntries(Object.entries(frames).map(([state, frame]) => [state, normalizeArt(frame, `frames.${state}`)]));
  if (base === null && Object.keys(framesByState).length === 0) {
    throw new TypeError('A mascot needs art or at least one frame.');
  }
  mascotsByKind.set(kind, Object.freeze({ base, frames: Object.freeze(framesByState) }));
}

export function unregisterAgentMascot(kind) {
  mascotsByKind.delete(kind);
}

/** The picture for `kind` in `state`, or null when the agent has no art and the cursor keeps its pointer. */
export function resolveAgentMascot(kind, state = 'idle') {
  const mascot = mascotsByKind.get(kind);
  if (!mascot) {
    return null;
  }
  return mascot.frames[state] ?? mascot.base ?? mascot.frames.idle ?? null;
}

// The Crucible pot is the one mascot Studio carries itself: the brand kit mark that the Studio menu already draws.
function buildCruciblePot(documentReference) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const mark = documentReference.createElementNS(svgNamespace, 'svg');
  mark.setAttribute('viewBox', CRUCIBLE_MARK_VIEW_BOX);
  for (const [layer, pathData] of CRUCIBLE_MARK_LAYERS) {
    const path = documentReference.createElementNS(svgNamespace, 'path');
    path.setAttribute('class', `crucible-studio-mark-${layer}`);
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('d', pathData);
    mark.append(path);
  }
  return mark;
}

registerAgentMascot('crucible', { art: { build: buildCruciblePot } });
