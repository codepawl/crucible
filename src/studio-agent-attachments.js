// What the person has attached for the next message to the Studio agent chat. Today that is one face rule from the Face rule tab.
// The chat takes the attachment when it sends, writes it after the person's words as a plain text block, and the tab clears its chip
// through `subscribeAgentAttachment`. One module-level slot, because there is one chat and one next message.
let pending = null;
const listeners = new Set();

function notify() {
  for (const listener of listeners) listener(pending);
}

/** The text block the agent reads: the part, the sentence, the rule for a `select` field, and how far to trust it. */
export function faceRuleMessageBlock(attachment) {
  const trust = attachment.exact === false
    ? 'not exact: it is the closest rule found, so check the count before editing'
    : attachment.robust ? 'exact, and it holds when the mesh is rebuilt' : 'exact on this mesh, and it may drift after a rebuild';
  return [
    `Face selection on part "${attachment.id}": ${attachment.label}.`,
    `Use this as the select rule: ${JSON.stringify(attachment.rule)}`,
    `Rule quality: ${trust}.`,
  ].join('\n');
}

export function setAgentAttachment(attachment) {
  if (attachment !== null && (typeof attachment !== 'object' || attachment.kind !== 'faces' || !attachment.rule)) {
    throw new TypeError('An agent attachment is null or { kind: "faces", id, label, rule, exact, robust }.');
  }
  pending = attachment;
  notify();
}

export function getAgentAttachment() {
  return pending;
}

/** The text to add after the person's words when sending, or an empty string; sending clears the attachment. */
export function takeAgentAttachmentText() {
  if (!pending) return '';
  const block = faceRuleMessageBlock(pending);
  pending = null;
  notify();
  return `\n\n${block}`;
}

export function subscribeAgentAttachment(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
