# Reviewing a Crucible pull request

How a person or an agent reviews a change here. [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) hold the rules a
change must follow. This file says what a review reports and how.

## What to report

**Important** is anything that changes behavior for someone who uses Crucible:

- A bug: wrong output, a crash, a hang, lost data, a broken MCP tool, CLI command or page.
- A break of the `.cru` v2 scene format. A recipe that loaded before now fails or renders differently. A field is renamed or
  removed, or a default changes. Or `schemaVersion: 1` scenes lose their untouched v1 path. The contract is in
  [docs/agent-scene.md](docs/agent-scene.md#recipe-contract) and the check in `src/agent-scene-v2.js`.
- A scene builder that is no longer deterministic for the same seed.
- An MCP tool that now accepts arbitrary code, a remote asset URL or an unbounded count or size
  ([SECURITY.md](.github/SECURITY.md)).
- An error at a public boundary that no longer says what failed and what to pass instead.
- A test weakened, skipped or deleted to make it pass.

**Nit** is style: naming, a long function, a comment that restates the code, wording in docs. Report at most 5 Nits in one
review. Pick the ones that matter most and drop the rest.

## Evidence

Every claim about behavior cites `file:line` from the pull request's head, and says what input leads to the wrong result.
"This might break X" without a line and an input is not a finding. When you are not sure, run it: the
[verify skill](.claude/skills/verify/SKILL.md) has the commands.

## What to skip

- Lockfiles (`package-lock.json`) and generated or built output (`build/`, `public/` copies, `artifacts/`, wasm bundles).
- What the `Test` workflow runs as a step. A full run covers change notes and protected files, bundle size, tool cost,
  coverage, the unit tests and the package job. The package job checks the links of the packed docs and the published site.
  Do not repeat those gates as findings.
- The repository-wide gates are not CI steps: names, outside names, every repository link (`AGENTS.md` included), tool
  schemas and guide fields. They run in `npm run preflight` and `scripts/check.sh`. Skip them only when the description
  pastes a passing run. Otherwise run `bash scripts/check.sh` and report what fails.
- CI coverage above holds for a full run only. A pull request that changes only docs, change notes, Markdown, site pages or the Studio UI
  gets a light run (`scripts/ci-plan.mjs`). That runs the affected tests, with no shards and no coverage gate. On a light run,
  review the behavior of the changed code yourself.
- Looks (shaders, lighting, materials, post): a look change carries `hold:look-approval` and the maintainer judges it on a
  rendered still. Report a look change only when it also breaks behavior.

## Shape of a review

List Important findings first, then Nits. For each: severity, `file:line`, what goes wrong and for which input, and the fix if it
is clear. A review with no Important finding says so in one line.
