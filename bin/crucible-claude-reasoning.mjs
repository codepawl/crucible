// Request fields that carry `--effort` on Claude routes: adaptive thinking plus `output_config.effort` on current
// models, a fixed thinking budget on the older models that still take one.
import { MANAGED_MODEL_ALIASES } from './crucible-ai-providers.mjs';

const CLAUDE_MODEL_PATTERN = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/;
const LEGACY_THINKING_BUDGET_TOKENS = Object.freeze({ low: 1024, medium: 4096, high: 16000 });
const MIN_LEGACY_THINKING_BUDGET_TOKENS = 1024;

/** `adaptive` for models that take adaptive thinking and effort, `budget` for Claude 3.7 to 4.5, `none` for older models with no thinking. */
export function classifyClaudeThinkingMode(modelName) {
  const resolvedName = MANAGED_MODEL_ALIASES[modelName] ?? modelName;
  const bareName = String(resolvedName).split('/').pop();
  if (/^claude-(?:\d|instant)/.test(bareName)) {
    return bareName.startsWith('claude-3-7-') ? 'budget' : 'none';
  }
  const match = CLAUDE_MODEL_PATTERN.exec(bareName);
  if (!match) {
    return 'adaptive';
  }
  const [, family, majorText, minorText] = match;
  const major = Number(majorText);
  const minor = Number(minorText ?? 0);
  if (family === 'fable' || family === 'mythos' || major >= 5) {
    return 'adaptive';
  }
  const hasAdaptiveFamily = family === 'opus' || family === 'sonnet';
  return major === 4 && minor >= 6 && hasAdaptiveFamily ? 'adaptive' : 'budget';
}

/** The fields to merge into an Anthropic Messages request body; empty when no valid effort is set. */
export function buildClaudeReasoningFields({ model, effort, maxTokens, validLevels }) {
  if (!validLevels.includes(effort)) {
    return {};
  }
  const thinkingMode = classifyClaudeThinkingMode(model);
  if (thinkingMode === 'none') {
    return {};
  }
  if (thinkingMode === 'adaptive') {
    return { thinking: { type: 'adaptive' }, output_config: { effort } };
  }
  const budgetTokens = Math.min(LEGACY_THINKING_BUDGET_TOKENS[effort], maxTokens - 1);
  if (budgetTokens < MIN_LEGACY_THINKING_BUDGET_TOKENS) {
    const error = new Error(
      `--effort ${effort} needs --max-tokens above ${MIN_LEGACY_THINKING_BUDGET_TOKENS} on ${model}, which takes a fixed thinking budget; got ${maxTokens}. Raise --max-tokens or drop --effort.`,
    );
    error.category = 'fatal';
    throw error;
  }
  return { thinking: { type: 'enabled', budget_tokens: budgetTokens } };
}
