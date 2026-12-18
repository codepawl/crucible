import { createDiagnosticBag } from '../../src/diagnostic-bag.js';
import { toFindingResult } from '../../src/finding-contract.js';
import { createSceneBvhCache } from '../../src/scene-bvh-cache.js';
import { compileScene } from './src/compile-gate.js';
import { lintScene } from './src/scene-linter.js';
import { DEFAULT_LINTER_OPTIONS, extractIgnoreMap, LINTER_RULES, resolveLinterOptions } from './src/rules.js';

export { compileScene, lintScene, createSceneBvhCache, DEFAULT_LINTER_OPTIONS, extractIgnoreMap, LINTER_RULES };

/**
 * Run both the Compiler gate and the Geometry Linter into one severity-ranked Top-N DiagnosticBag result.
 * Compiler hard-block errors always outrank linter warnings in the bounded response.
 */
export function runSceneGate({ recipe = null, parts = [], revision = 0, bvhCache = null } = {}, options = {}) {
  const resolved = resolveLinterOptions(options);
  const ignore = extractIgnoreMap(recipe, resolved.ignore);
  const cache = bvhCache ?? createSceneBvhCache();
  const compiler = compileScene({ recipe, parts }, { ...resolved, maxFindings: 1000, ignore });
  const linter = lintScene({ recipe, parts, revision, bvhCache: cache }, { ...resolved, maxFindings: 1000, ignore });

  const combined = createDiagnosticBag({ maxFindings: resolved.maxFindings });
  combined.merge(compiler.findings);
  combined.merge(linter.findings);
  const result = toFindingResult(combined, { stage: 'gate', maxFindings: resolved.maxFindings });
  result.counts.suppressed = compiler.counts.suppressed + linter.counts.suppressed;
  return result;
}
