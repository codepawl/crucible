import { CRUCIBLE_MARK_LAYERS, CRUCIBLE_MARK_VIEW_BOX } from './studio-brand-mark.js';
// The art of an agent cursor. The host names which agent is driving (`claude-code`, `codex` and so on); this registry
// maps that id to the picture the cursor wears. An id without art wears the shared `default` mascot, so a host can name any agent and every label still carries a mark.
// Art is page-owned: an image URL of the page's own assets, an inline SVG string (shown through an image element, so it
// can run no script and load nothing), or a function that builds an SVG element from the page's own code.

export const AGENT_MASCOT_STATES = Object.freeze(['idle', 'thinking', 'working', 'done']);
const AGENT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const MAXIMUM_INLINE_SVG_LENGTH = 20000;
// Same-origin paths and inline images only: a remote address would let a model-chosen string load from anywhere.
const OWN_ASSET_URL = /^(?:data:image\/(?:svg\+xml|png|webp|gif)[;,]|(?![a-z][a-z0-9+.-]*:|\/\/)[^\s]+$)/i;

const DEFAULT_AGENT_KIND = 'default';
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
 * Registers the cursor art of one agent. The kind `default` replaces the shared mascot that every agent without art wears. `art` is the picture for every state; `frames` optionally overrides it per state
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

/** Removes the art of `kind`. Removing `default` brings the built-in default mascot back instead of leaving none. */
export function unregisterAgentMascot(kind) {
  mascotsByKind.delete(kind);
  if (kind === DEFAULT_AGENT_KIND) {
    mascotsByKind.set(DEFAULT_AGENT_KIND, builtInDefaultMascot);
  }
}

/** True when `kind` has art of its own. The shared default mascot does not count, so a caller can tell the two apart. */
export function hasOwnAgentMascot(kind) {
  return kind !== DEFAULT_AGENT_KIND && mascotsByKind.has(kind);
}

function pictureFor(mascot, state) {
  return mascot.frames[state] ?? mascot.base ?? mascot.frames.idle ?? null;
}

/** The picture for `kind` in `state`: its own art when it has some, otherwise the default mascot's (null only if the default has no picture). */
export function resolveAgentMascot(kind, state = 'idle') {
  const own = mascotsByKind.get(kind);
  const ownPicture = own ? pictureFor(own, state) : null;
  if (ownPicture !== null) {
    return ownPicture;
  }
  const fallback = mascotsByKind.get(DEFAULT_AGENT_KIND);
  return fallback ? pictureFor(fallback, state) : null;
}

// The default mascot is one soft blob with two big round eyes cut out as holes, so the label behind it shows through.
// It is filled with currentColor, which is the agent colour the cursor sets, and has no outline, shadow or gradient.
const BLOB_BODY = 'M8 1.5C11.7 1.5 14.5 4.3 14.5 8.4C14.5 12.2 11.9 14.5 8 14.5C4.1 14.5 1.5 12.2 1.5 8.4C1.5 4.3 4.3 1.5 8 1.5Z';
const BLOB_EYES = 'M4 8.2a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0ZM8.6 8.2a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z';
const THINKING_BODY = 'M8.4 5.6C11.6 5.6 14 7.9 14 11.2C14 14 11.8 15.5 8.4 15.5C5 15.5 2.6 14 2.6 11.2C2.6 7.9 5.2 5.6 8.4 5.6Z';
const THINKING_EYES = 'M4.6 11a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0ZM9 11a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z';
const THINKING_DOTS = 'M3.3 2.6a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM7 1.9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM10.7 2.6a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z';

function buildBlob(documentReference, pathData, transform) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const picture = documentReference.createElementNS(svgNamespace, 'svg');
  picture.setAttribute('viewBox', '0 0 16 16');
  const path = documentReference.createElementNS(svgNamespace, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', pathData);
  if (transform) {
    path.setAttribute('transform', transform);
  }
  picture.append(path);
  return picture;
}

const builtInDefaultMascot = Object.freeze({
  base: Object.freeze({ build: documentReference => buildBlob(documentReference, `${BLOB_BODY}${BLOB_EYES}`) }),
  frames: Object.freeze({
    thinking: Object.freeze({ build: documentReference => buildBlob(documentReference, `${THINKING_BODY}${THINKING_EYES}${THINKING_DOTS}`, 'rotate(-6 8 10)') }),
  }),
});
mascotsByKind.set(DEFAULT_AGENT_KIND, builtInDefaultMascot);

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
