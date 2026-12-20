# Review a saved scene

Use this command when a local recipe and camera plan already exist. Keep a live MCP session for interactive editing.

1. Check `crucible review --help` on the installed version.
2. Save a plan such as this one in `views.json`. Replace `wing` with a node ID from the recipe.

```json
{
  "operations": [{ "type": "set-node", "id": "wing", "visible": true }],
  "watch": ["wing"],
  "shots": [{ "motionTime": 0 }, { "motionTime": 0.5 }, { "motionTime": 1 }]
}
```

3. Run `crucible review scene.cru --plan views.json --out proof` with a new directory.
4. Inspect `proof/grid.png`. Check `proof/review.json` for findings and `proof/edited.cru` for the result of edits.
5. For timeline text, render the affected interval with a job. The grid only shows scene poses and node labels.

Omit `operations` for a read-only review. For other angles, give each shot a `camera` with `eye` and `target`.
The command samples up to four shots. Use `watch` for up to 24 edited or nearby IDs. Check `occludedBy` for hidden details.
Set `minVisiblePixels` to the minimum area you need at the sampled resolution.
Use `insideFrame: true` for parts that need a margin on all sides.
Set `separate: true` only when the watched parts must have a visible gap. Contact on screen can be intentional.
If the command is unavailable, use `scene_review` with the same shots in MCP.