# Agent modeling suite

On-demand A/B benchmark for testing how well AI agents build and repair 3D scenes through the Crucible MCP tools. Pull requests do not require running this suite (`npm run tool-cost`, `npm run check:tool-schemas` and `smoke:mcp*` cover per-PR checks).

## Running

`provider-runner.mjs` drives any configured Crucible AI provider (`anthropic`, `openai`, `gemini`, `openrouter`, or an offline mock) directly against a fresh local Crucible MCP server and grades exported recipes deterministically with geometric checks plus the `packages/linter` scene gate.

```sh
# Dry run to inspect the v2 tasks
npm run bench:agent -- --suite v2 --dry-run

# Run the v2 suite on Anthropic Haiku with 2 workers and a $2 cost ceiling
ANTHROPIC_API_KEY=... npm run bench:agent -- \
  --provider anthropic \
  --model claude-haiku-5-5 \
  --suite v2 \
  --runs 3 \
  --concurrency 2 \
  --max-cost-usd 2 \
  --backend cpu \
  --label v2-haiku
```

Results write to `bench/agent-modeling/results/provider-<label>.json` (gitignored so local experiment outputs stay out of commits).

## Key flags

- `--suite v2|v1|all`: choose the 4 schema v2 spatial/linter tasks (`v2-tasks.mjs`), the v1 modeling suite (`suite.mjs`), or both.
- `--tasks <a,b>`: run a subset of task ids.
- `--provider <name>` and `--model <id>`: choose the routed model provider (`bin/crucible-ai-providers.mjs`).
- `--linter on|off`, `--v2 on|off`, `--nbv on|off`: toggle ablation flags for controlled A/B measurements.
- `--concurrency <n>`: run up to `n` independent task attempts in parallel (`1` to `8`, default `1`).
- `--max-cost-usd <n>`: stop scheduling new attempts once estimated cumulative token spend reaches `n` USD.
- `--backend cpu|gpu`: select the preview renderer backend.
- `--offline-mock <file>`: replay scripted model turns for deterministic tests (`tests/provider-runner.test.js`).
