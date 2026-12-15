// The agent bench in one command: every task in suite.mjs, k runs each, on each model, through headless
// `claude -p` with the Crucible MCP config (run.mjs does the per-run work: clean temp folder, MCP server only, grader).
// Runs use the Claude Code subscription, so the summary has tokens, calls and time and never dollars.
//
// node bench/agent-modeling/bench.mjs --claude <claude executable> --models haiku,sonnet,opus --runs 3 --label baseline
//   [--tasks crate,look-fog] [--kinds look,light] [--topics relations,explosion] [--dry-run] [--suggest <base ref>] [--smoke] [--skill-mode none|legacy|references] [--findings off] [--backend gpu|cpu] [--budget 3] [--timeout 1200] [--resume] [--prompt-note <text>]
//
// --tasks, --kinds and --topics add to each other (a union of the tasks named, of the kinds and of the tasks tagged with a topic);
// with none of them the bench runs every task in suite.mjs. --tasks also takes the tasks scenes.mjs defines that the default run
// leaves out (findings-fix). An unknown task, kind or topic is an error that lists the valid ones. --dry-run
// prints the selected tasks and stops. --suggest <base ref> prints the bench command for the current branch's diff against that
// ref (a full bench for the MCP server file or SKILL.md, a subset for a reference file under skills/ and a subset otherwise; a skill change adds --skill-mode references) and stops. Bench what changed (subsets.mjs); the full
// bench runs for those shared changes and once before a release cut.
//
// --prompt-note <text> appends one line to every task prompt (prompt-note.mjs) and records it, to compare prompt wording.
// --smoke runs the two smoke tasks once. --resume continues the same label (same models, same --runs): attempts already
// recorded are skipped. The summary goes to bench/agent-modeling/results/bench-<label>.json and holds the per-run records
// of every model, so `compare-bench.mjs` can diff it against another bench file.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { benchSummary, formatSummaryTable } from './bench-summary.mjs';
import { BENCH_TASKS, OPTIONAL_TASK_IDS, SMOKE_TASKS } from './suite.mjs';
import { selectTasks, skillModeAdvice, subsetCommand, suggestSubset } from './subsets.mjs';
import { resolveSkillMode } from './skill-prompt.mjs';
import { resolvePromptNote } from './prompt-note.mjs';

const resultsDirectory = join(resolve(import.meta.dirname), 'results');

/** Parse and validate CLI flags for `bench/agent-modeling/bench.mjs`. */
export function parseBenchArguments(argumentList = process.argv.slice(2)) {
  const { values: options } = parseArgs({
    args: argumentList,
    options: {
      claude: { type: 'string', default: process.env.CLAUDE_EXECUTABLE ?? 'claude' },
      models: { type: 'string', default: 'haiku,sonnet,opus' },
      runs: { type: 'string', default: '3' },
      label: { type: 'string', default: 'bench' },
      tasks: { type: 'string' },
      kinds: { type: 'string' },
      topics: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      suggest: { type: 'string' },
      'skill-mode': { type: 'string' },
      smoke: { type: 'boolean', default: false },
      backend: { type: 'string', default: 'gpu' },
      budget: { type: 'string', default: '3' },
      timeout: { type: 'string', default: '1200' },
      resume: { type: 'boolean', default: false },
      findings: { type: 'string', default: 'on' },
      linter: { type: 'string', default: 'on' },
      v2: { type: 'string', default: 'on' },
      nbv: { type: 'string', default: 'on' },
      'prompt-note': { type: 'string' },
    },
  });
  const runs = options.smoke ? 1 : Number(options.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new RangeError('--runs must be a whole number from 1');
  if (!['on', 'off'].includes(options.findings)) throw new RangeError('--findings must be on or off');
  if (!['on', 'off'].includes(options.linter)) throw new RangeError('--linter must be on or off');
  if (!['on', 'off'].includes(options.v2)) throw new RangeError('--v2 must be on or off');
  if (!['on', 'off'].includes(options.nbv)) throw new RangeError('--nbv must be on or off');
  return { options, runs };
}

/** Build CLI arguments forwarded by `bench.mjs` to `run.mjs` for one model. */
export function buildRunModelArguments({ options, model, taskIds, runs, skillMode, benchName, runName, promptNote }) {
  return [
    join(import.meta.dirname, 'run.mjs'),
    '--claude', options.claude, '--model', model, '--tasks', taskIds.join(','), '--runs', String(runs),
    '--backend', options.backend, '--budget', options.budget, '--timeout', options.timeout,
    '--findings', options.findings, '--linter', options.linter, '--v2', options.v2, '--nbv', options.nbv,
    '--skill-mode', skillMode, '--label', benchName, '--run-name', runName,
    ...(options.resume ? ['--resume', runName] : []),
    ...(promptNote ? ['--prompt-note', promptNote] : []),
  ];
}

async function main() {
  const { options, runs } = parseBenchArguments(process.argv.slice(2));
  if (options.suggest) {
    const changedPaths = execFileSync('git', ['diff', '--name-only', `${options.suggest}...HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const suggestion = suggestSubset(changedPaths);
    const { reason, command } = subsetCommand(suggestion, options.label === 'bench' ? '<branch>' : options.label);
    console.log(`${changedPaths.length} changed files against ${options.suggest}: ${reason}`);
    if (suggestion.unmapped.length) console.log(`Not mapped to a task: ${suggestion.unmapped.join(', ')}`);
    if (command) console.log(command);
    for (const line of skillModeAdvice(suggestion, command, options.suggest)) console.log(line);
    return;
  }
  const skillMode = resolveSkillMode({ skillMode: options['skill-mode'] });
  const promptNote = resolvePromptNote(options['prompt-note']);
  const hasSelection = options.tasks || options.kinds || options.topics;
  const taskIds = options.smoke && !hasSelection ? SMOKE_TASKS : selectTasks(options, BENCH_TASKS, OPTIONAL_TASK_IDS);
  if (options['dry-run']) {
    console.log(`${taskIds.length} of ${BENCH_TASKS.length} tasks: ${taskIds.join(', ')}`);
    if (promptNote) console.log(`Prompt note: ${promptNote}`);
    return;
  }
  const models = options.models.split(',');
  const benchName = options.smoke ? `smoke-${options.label}` : options.label;

  function runModel(model) {
    const runName = `bench-${benchName}-${model}`;
    const argumentsList = buildRunModelArguments({ options, model, taskIds, runs, skillMode, benchName, runName, promptNote });
    return new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, argumentsList, { stdio: 'inherit', windowsHide: true });
      child.on('error', reject);
      child.on('close', async code => {
        if (code !== 0) return reject(new Error(`run.mjs for ${model} exited with ${code}`));
        const summary = JSON.parse(await readFile(join(resultsDirectory, `${runName}.json`), 'utf8'));
        // The session's cost estimate is not what a subscription run costs, so the bench file leaves it out.
        resolvePromise(summary.records.map(({ costUsd, ...record }) => record));
      });
    });
  }

  await mkdir(resultsDirectory, { recursive: true });
  const recordsByModel = {};
  for (const model of models) {
    console.log(`\n== ${model}: ${taskIds.length} tasks x ${runs} runs ==`);
    recordsByModel[model] = await runModel(model);
  }

  const summary = benchSummary(recordsByModel, runs);
  const benchFile = join(resultsDirectory, `bench-${benchName}.json`);
  await writeFile(benchFile, `${JSON.stringify({ bench: benchName, date: new Date().toISOString(), runsPerTask: runs, tasks: taskIds, backend: options.backend, findings: options.findings, linter: options.linter, v2: options.v2, nbv: options.nbv, skillMode, promptNote, summary, recordsByModel }, null, 2)}\n`);
  console.log(`\n${formatSummaryTable(summary, runs)}\n\nBench file: bench/agent-modeling/results/bench-${benchName}.json`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
