// Wave 1 benchmark baseline grader: scores recipes through @codepawlhq/crucible-linter and summarizes
// compiler/linter failure taxonomy alongside fixRounds and token usage from recorded agent-modeling runs.
//
// Usage:
//   node bench/agent-modeling/linter-grade.mjs [--json] [--results <path>]
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAgentScene, loadAllAgentSceneModules, loadMeshBooleans, loadPhysicsEngine } from '../../src/agent-scene.js';
import { createSceneBvhCache, runSceneGate } from '../../packages/linter/index.mjs';
import { STUDIO_TEMPLATES, buildTemplateRecipe } from '../../src/studio-templates.js';
import { REFERENCES } from './references.mjs';
import { SCENE_REFERENCES } from './scenes.mjs';
import { countFixRounds, isMcpRender, isMcpWrite } from './fix-rounds.mjs';

const benchDirectory = dirname(fileURLToPath(import.meta.url));
const coldDirectory = join(benchDirectory, 'cold-recipes');

/** Grade one procedural recipe with the Wave 1 compiler gate and geometry linter. */
export function gradeRecipeWithLinter(recipe, options = {}) {
  const bvhCache = createSceneBvhCache();
  const scene = createAgentScene(recipe, {}, { bvhCache });
  const report = runSceneGate(
    {
      recipe: scene.exportRecipe(),
      parts: scene.parts,
      revision: scene.revision,
      bvhCache: scene.bvhCache,
    },
    options,
  );
  return {
    ok: report.ok,
    clean: report.counts.errors === 0 && report.counts.warnings === 0,
    parts: scene.parts.length,
    counts: report.counts,
    findings: report.findings,
  };
}

/** Collect cold-recipes, benchmark references, scene references, and Studio template recipes. */
export function collectSuiteRecipes() {
  const suites = { cold: [], references: [], sceneReferences: [], templates: [] };
  for (const filename of readdirSync(coldDirectory).filter(name => name.endsWith('.json')).sort()) {
    const recipe = JSON.parse(readFileSync(join(coldDirectory, filename), 'utf8'));
    suites.cold.push({ id: filename.replace(/\.recipe\.json$/, ''), recipe });
  }
  for (const [id, entry] of Object.entries(REFERENCES)) {
    const recipe = typeof entry === 'function' ? entry() : entry;
    if (recipe?.format === 'crucible.scene') {
      suites.references.push({ id, recipe });
    }
  }
  for (const [id, entry] of Object.entries(SCENE_REFERENCES)) {
    const recipe = typeof entry === 'function' ? entry() : entry;
    if (recipe?.format === 'crucible.scene') {
      suites.sceneReferences.push({ id, recipe });
    }
  }
  for (const id of Object.keys(STUDIO_TEMPLATES)) {
    suites.templates.push({ id, recipe: buildTemplateRecipe(id) });
  }
  return suites;
}

function summarizeRecordGroup(records) {
  let totalFixRounds = 0;
  let totalToolCalls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let passed = 0;

  for (const record of records) {
    if (record.pass) {
      passed++;
    }
    const fixRounds = typeof record.fixRounds === 'number'
      ? record.fixRounds
      : Array.isArray(record.steps)
        ? countFixRounds(record.steps, { isRender: isMcpRender, isWrite: isMcpWrite })
        : 0;
    totalFixRounds += fixRounds;
    totalToolCalls += record.toolCalls ?? 0;
    totalInputTokens += record.tokens?.input ?? record.inputTokens ?? 0;
    totalOutputTokens += record.tokens?.output ?? record.outputTokens ?? 0;
  }

  const count = records.length;
  return {
    tasks: count,
    passed,
    meanFixRounds: count > 0 ? Number((totalFixRounds / count).toFixed(2)) : 0,
    totalFixRounds,
    meanToolCalls: count > 0 ? Number((totalToolCalls / count).toFixed(2)) : 0,
    meanInputTokens: count > 0 ? Math.round(totalInputTokens / count) : 0,
    meanOutputTokens: count > 0 ? Math.round(totalOutputTokens / count) : 0,
    totalInputTokens,
    totalOutputTokens,
  };
}

/** Summarize fixRounds and token metrics from a recorded bench/agent-modeling run or multi-model bench JSON. */
export function summarizeRunMetrics(runData) {
  if (runData?.recordsByModel && typeof runData.recordsByModel === 'object') {
    const byModel = {};
    const allRecords = [];
    for (const [modelName, modelRecords] of Object.entries(runData.recordsByModel)) {
      if (!Array.isArray(modelRecords)) {
        continue;
      }
      allRecords.push(...modelRecords);
      byModel[modelName] = summarizeRecordGroup(modelRecords);
    }
    return {
      run: runData.bench ?? runData.run ?? null,
      linter: runData.linter ?? 'off',
      ...summarizeRecordGroup(allRecords),
      byModel,
    };
  }
  const records = Array.isArray(runData?.records) ? runData.records : [];
  return {
    run: runData?.run ?? null,
    linter: runData?.linter ?? 'off',
    ...summarizeRecordGroup(records),
  };
}

/** Grade a list of `{ id, recipe }` entries and aggregate rule failure taxonomy. */
export function gradeSuiteBaseline(entries, options = {}) {
  const taxonomy = {};
  const details = [];
  let compilerPass = 0;
  let zeroFindingCount = 0;

  for (const { id, recipe } of entries) {
    const graded = gradeRecipeWithLinter(recipe, options);
    if (graded.ok) {
      compilerPass++;
    }
    if (graded.clean) {
      zeroFindingCount++;
    }
    for (const finding of graded.findings) {
      taxonomy[finding.code] = (taxonomy[finding.code] ?? 0) + 1;
    }
    details.push({
      id,
      ok: graded.ok,
      clean: graded.clean,
      parts: graded.parts,
      errors: graded.counts.errors,
      warnings: graded.counts.warnings,
      codes: graded.findings.map(finding => finding.code),
    });
  }

  return {
    total: entries.length,
    compilerPass,
    zeroFindingCount,
    taxonomy,
    details,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const resultsIndex = args.indexOf('--results');
  const resultsPath = resultsIndex >= 0 ? args[resultsIndex + 1] : null;

  await loadAllAgentSceneModules();
  await loadMeshBooleans();
  await loadPhysicsEngine();

  const suites = collectSuiteRecipes();
  const report = {
    cold: gradeSuiteBaseline(suites.cold),
    references: gradeSuiteBaseline(suites.references),
    sceneReferences: gradeSuiteBaseline(suites.sceneReferences),
    templates: gradeSuiteBaseline(suites.templates),
    ...(resultsPath ? { runMetrics: summarizeRunMetrics(JSON.parse(readFileSync(resolve(resultsPath), 'utf8'))) } : {}),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  for (const [name, summary] of Object.entries(report)) {
    if (name === 'runMetrics') {
      console.log(`Run ${summary.run} (linter=${summary.linter}): passed=${summary.passed}/${summary.tasks}, meanFixRounds=${summary.meanFixRounds}, meanToolCalls=${summary.meanToolCalls}`);
      continue;
    }
    console.log(`${name}: ${summary.total} recipes, compilerOk=${summary.compilerPass}/${summary.total}, zeroFindings=${summary.zeroFindingCount}/${summary.total}, taxonomy=${JSON.stringify(summary.taxonomy)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
