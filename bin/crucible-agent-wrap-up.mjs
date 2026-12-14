// Tells the model to finish cleanly when a `crucible agent` run is close to its --max-turns limit.
// The run has no total time limit: --timeout bounds one model request, so only turns are counted.

export const WRAP_UP_TURN_FRACTION = 0.2;
export const WRAP_UP_MAX_TURNS_BEFORE_LIMIT = 8;

/** How many turns before the limit (counting the turn about to be sent) the notice goes out. */
export function wrapUpThresholdTurns(maxTurns) {
  const fractionOfLimit = Math.ceil(maxTurns * WRAP_UP_TURN_FRACTION);
  return Math.min(WRAP_UP_MAX_TURNS_BEFORE_LIMIT, Math.max(1, fractionOfLimit));
}

/**
 * True for exactly one turn per run: the first turn whose remaining count, itself included, equals the threshold.
 * Turn 0 is never chosen because the first request has no earlier tool results to carry a note.
 */
export function shouldSendWrapUpNotice({ turnIndex, maxTurns }) {
  return turnIndex > 0 && maxTurns - turnIndex === wrapUpThresholdTurns(maxTurns);
}

export function buildWrapUpNotice({ turnIndex, maxTurns }) {
  const turnsLeft = maxTurns - turnIndex;
  const turnWord = turnsLeft === 1 ? 'turn' : 'turns';
  return [
    `Notice: this run has ${turnsLeft} ${turnWord} left, counting this one (limit ${maxTurns}).`,
    'Finish the edit you are on, save the scene with the tool you already use for it,',
    'and end with a short summary of what is done and what is left.',
  ].join(' ');
}

/** The text a person reads when a run stops at the limit; the scene file is written after every edit. */
export function buildTurnLimitMessage({ maxTurns, maxAllowedTurns, recipeUpdated, outPath, sessionPath }) {
  const saved = recipeUpdated
    ? `Your scene edits so far are saved to ${outPath}.`
    : 'No scene edits were saved because the run made none.';
  const canRaise = maxTurns < maxAllowedTurns;
  const raise = canRaise ? `Pass a higher --max-turns up to ${maxAllowedTurns}` : 'Run it again';
  const resume = sessionPath
    ? ` to continue with --session ${sessionPath}.`
    : ' to continue; add --session <file.json> next time to keep the conversation.';
  return `Stopped at the --max-turns limit (${maxTurns} turns) before the model finished. ${saved} ${raise}${resume}`;
}
