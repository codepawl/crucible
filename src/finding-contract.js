// One finding shape for every checker: the linter rules, scene diagnostics, render frame checks and the mesh gate.
// The severities match diagnostic-bag (a test keeps them equal) but are written out here, so the browser chunk does not pull in the whole bag.
export const FINDING_SEVERITIES = Object.freeze(['error', 'warning', 'info']);
export const WHOLE_SCENE = 'scene';
export const NO_FIX_KNOWN = 'No fix is known for this finding; read the message.';

const CONTRACT_FIELDS = Object.freeze(['id', 'severity', 'message', 'where', 'fix']);

function requireText(value, field, example) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`A finding needs a non-empty string ${field}, got ${JSON.stringify(value)}. Pass ${example}.`);
  }
  return value;
}

/**
 * Build one finding: `id` names the rule, `where` names the node, part, asset or setting it concerns,
 * and `fix` names the next action. Extra fields (counts, samples, measured values) ride along unchanged.
 */
export function createFinding({ id, severity, message, where, fix, ...details } = {}) {
  requireText(id, 'id', 'the rule name such as "floating-part"');
  if (!FINDING_SEVERITIES.includes(severity)) {
    throw new RangeError(`A finding severity must be one of ${FINDING_SEVERITIES.join(', ')}, got ${JSON.stringify(severity)}. Pass one of those.`);
  }
  requireText(message, 'message', 'one sentence saying what is wrong');
  requireText(where, 'where', `the node, part or asset name, or "${WHOLE_SCENE}"`);
  requireText(fix, 'fix', 'the next action that resolves it');
  return { id, severity, message, where, fix, ...details };
}

export function isFinding(value) {
  if (!value || typeof value !== 'object') {
    return false;
  }
  try {
    createFinding(value);
    return true;
  } catch {
    return false;
  }
}

const UNNAMED_RULE = 'unnamed-finding';
// A checker that gave no severity still found something worth showing; a warning ranks it above info and below a blocking error.
const DEFAULT_LIFTED_SEVERITY = 'warning';

// The first value usable as contract text: a non-empty string, or a number such as a particle system index, written as a string.
function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/**
 * Lift a checker's own entry into the contract while keeping its old fields: `code` or `kind` becomes `id`,
 * `target`, `node_id` or `path` becomes `where`, and `fix_hint` becomes `fix`.
 * Lifting happens when a result is read, so it never throws: a missing id, message, where or fix gets a stated
 * fallback and an unknown severity becomes a warning. `createFinding` stays strict for new emitters.
 */
export function withFindingContract(entry, fallback = {}) {
  const id = firstText(entry.id, entry.code, entry.kind, fallback.id) ?? UNNAMED_RULE;
  const contract = {
    id,
    severity: FINDING_SEVERITIES.includes(entry.severity) ? entry.severity : DEFAULT_LIFTED_SEVERITY,
    message: firstText(entry.message, fallback.message) ?? `Finding ${id} gave no message.`,
    where: firstText(entry.where, entry.target, entry.node_id, entry.path, fallback.where) ?? WHOLE_SCENE,
    fix: firstText(entry.fix, entry.fix_hint, fallback.fix) ?? NO_FIX_KNOWN,
  };
  const legacy = Object.fromEntries(Object.entries(entry).filter(([field]) => !CONTRACT_FIELDS.includes(field)));
  return { ...legacy, ...contract };
}

/** A bag result whose findings all follow the contract, with the bag's own fields (code, node_id, fix_hint) kept. */
export function toFindingResult(bag, options) {
  const result = bag.toResult(options);
  return { ...result, findings: result.findings.map(finding => withFindingContract(finding)) };
}

/** The list a checker hands to an agent, every entry lifted into the contract. */
export function liftFindings(entries) {
  return entries.map(entry => withFindingContract(entry));
}
