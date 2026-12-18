# One shape for checker findings

Four checkers tell an agent what is wrong: the linter rules, the scene diagnostics that `scene_inspect` and `scene_review` return, the render frame checks, and the mesh gate that `mesh_inspect` reads. Each now reports a problem in the same five fields, so one reader handles all of them.

```json
{
  "id": "floating-part",
  "severity": "warning",
  "message": "This part touches no other part.",
  "where": "chair_leg_fl",
  "fix": "Translate it onto its neighbour, or ignore this if it is meant to stand alone."
}
```

- `id` names the rule. It is the old `code` (linter) or `kind` (diagnostics, frame checks, mesh gate).
- `severity` is `error`, `warning` or `info`, the set `diagnostic-bag.js` ranks by.
- `message` says what is wrong in one sentence.
- `where` names the node, part, asset or setting the finding concerns. A finding with no target says `scene`, and a mesh gate finding says `mesh` with the element indices in `sample`.
- `fix` names the next action.

Diagnostics lift at the point they reach the agent (`scene_inspect`, `scene_review`, render job metrics, `scene_look`). A diagnostic with no known fix says `No fix is known for this finding; read the message.`

The old fields stay beside the new ones, so nothing that reads `code`, `kind`, `target`, `node_id` or `fix_hint` changes. Extra numbers such as `count`, `sample` and `measured` ride along as before. MCP tool input schemas are unchanged.

## Build one

`createFinding` in `src/finding-contract.js` checks the five fields and throws an error that names the field and what to pass. `withFindingContract` lifts an old entry when a result is read, so it never throws: a missing message, where or fix gets a stated fallback, a number such as a particle system index becomes a string `where`, and an unknown or missing severity becomes `warning`. `toFindingResult` lifts every finding in a diagnostic bag result.

No `threshold` field is part of the contract yet.
