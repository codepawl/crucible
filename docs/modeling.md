# Profile, contour and path modeling

Available from version `0.4.0`.
The optional modeling entry builds its meshes itself and has no dependency on Three.js.
The core renderer does not import the modeling addon.

```js
import { lathe, extrude, tube } from '@codepawlhq/crucible/addons/modeling';

const vessel = lathe([[0, 0], [0.6, 0], [0.8, 1], [0.6, 2], [0, 2]]);
const panel = extrude([[-2, -2], [2, -2], [2, 2], [-2, 2]], {
  holes: [[[-1, -1], [-1, 1], [1, 1], [1, -1]]],
  depth: 0.2,
  bevel: 0.03,
});
const cable = tube([[0, 0, 0], [1, 1, 0], [2, 0, 1]], { radius: 0.04 });
```

Each result has Float32 positions, normalized normals and UV channel zero, plus Uint32 triangle indices.
UVs put v = 0 at the top of the image and read the right way round from outside, for `lathe` (profile listed bottom to top), `tube` and the built-in sphere and torus shapes.
Pass it as a part's `geometry` to `CrucibleRenderer`. Inputs are copied. Repeated instances can share the returned mesh.
These generators run when constructing a scene, rather than every frame.

## Lathe

`lathe(profile, { segments = 64, startAngle = 0, sweep = 2π, maxVertices = 250000 })`
revolves radius/height pairs around Y. Radii must be nonnegative, with at least one positive radius.
Angles use radians. Large start angles normalize modulo one turn before evaluation.
Segments range from 3 to 2048. UVs preserve the longitudinal seam.

Profiles with radius-zero ends meet the axis. Partial sweeps and open profile ends remain open.
Folded profiles can intersect themselves. This tool is not a solid Boolean solver.

## Extrude

`extrude(contour, { holes = [], depth = 1, steps = 1, bevel = 0, bevelThickness = bevel, bevelSegments = 3, maxVertices = 250000 })`
extrudes a simple XY polygon along positive Z. Holes must remain strictly inside the contour and cannot overlap, touch or nest.
Both polygon winding directions are accepted. A duplicated closing point is optional.
Bevels extend the caps from `-bevelThickness` to `depth + bevelThickness`.

Steps range from 1 to 256. Bevel segments range from 1 to 32.
Large bevels can intersect on narrow or concave shapes. Inspect the result and reduce bevel size to fit the local clearance.
The base contour validation does not establish that an arbitrary bevel produces a manifold solid.

## Tube

`tube(path, { radius = 0.1, segments = 64, radialSegments = 12, closed = false, maxVertices = 250000 })`
sweeps a circular cross-section along a centripetal Catmull-Rom curve through XYZ points.
Open paths need two points. Closed paths need three. Closed paths join the final sample back to the first.
Open tube ends have no caps. Paths can intersect themselves. A bad radius, `closed` flag, profile, contour or torus arc throws an error that names the field, the value received and an example; in a scene recipe the field starts with `geometries[i]`.

Segments range from 3 to 2048. Radial segments range from 3 to 128.

### Routing pipes, hoses and wires

Route every pipe, hose, conduit or electrical cable as **one continuous `tube` (or `curve`)** instead of chaining separate straight `cylinder` rods that meet or intersect at sharp 90-degree corners.

- Replace each sharp corner waypoint with a circular fillet arc whose bend radius is at least `3 * radius` (6 to 12 evenly spaced points along the arc, plus straight tangent samples just before and after the arc so the Catmull-Rom spline stays straight along straight runs and never overshoots or folds inside the bend).
- Give the bends enough rings. `tube` spreads its `segments` evenly over the length of the whole run, not per waypoint, so on a long run a short fillet can fall between two rings and the mesh cuts straight across the bend. Raise `segments` until each bend gets at least 8 rings: `segments >= 8 * runLength / bendArcLength`, up to 2048. When the formula asks for more than 2048, use a `curve` for that run. A `curve` takes `resolution` samples per span instead, so each fillet point already gets its own rings.
- Seat open ends inside terminal collars, glands or ferrules where the run enters a housing or connector.
- To move a flow indicator along the run with the `follow_path` constraint, do not reuse the fillet waypoints as they are. `follow_path` passes through its points on a uniform Catmull-Rom curve and spends the same time on every span, while `tube` uses a centripetal curve and `curve` uses Bezier spans. Where a long straight span meets the short spans of a fillet, the uniform curve drifts off the centreline at the bend and the indicator races down the straight and crawls round the bend. Give `follow_path` points spaced evenly along the run instead, no further apart than half the bend radius. `follow_path` takes at most 64 points, so on a run too long for that spacing, space them evenly as far apart as 64 points allow. On a 90-degree fillet half-radius spacing keeps the indicator within 1 % of the bend radius of the tube's centreline and moves it at a nearly steady speed (about 6 % variation, because `follow_path` steps the spline evenly, not its length). Reusing the fillet waypoints drifts about 6 %, and spacing the points a full bend radius apart about 4 %.

## Curve

`curve(points, { closed = false, radius = 0.05, taper, profile, resolution = 12, radialSegments = 8, maxVertices })`
sweeps a cross-section along a chain of cubic Bezier spans, the way a Blender curve with a bevel does.

- A point is `[x, y, z]`, which gets smooth automatic handles, or `{ position, handleIn, handleOut }` with handles as
  absolute positions (Blender's convention). A lone handle is mirrored. Open curves need two points, closed ones three, at most 1024.
- `resolution` is samples per span (1 to 64). The rings use the minimum-twist frames of `tube`.
- `taper` is 2 to 64 radius factors, at least 0, spread evenly along the arc length: `[1, 0.2]` thins to a fifth.
- `profile` is 3 to 256 `[x, y]` points of a closed cross-section in units of `radius`, either winding. Without it the
  section is a circle of `radialSegments` sides (3 to 128). Corners sharper than 40 degrees stay flat shaded.
- Open curves get flat caps with their own vertices, so the surface is closed and works with booleans.
- A `radius` of 0 or less, or a `closed` flag that is not true or false, throws an error that names that one field (`radius`, `closed` or `splines[1].closed`), the value received and an example; in a scene recipe the field starts with `geometries[i]`.

Volume, area and bounds match Blender 5.2 for an open and a closed Bezier curve with a round bevel to 2e-5
(`tests/blender-curve-text.test.js`). A Blender bevel resolution of `n` is `radialSegments: 4 + 2n`.

### Splines, shapes and trim

`curveSet(splines, options)` sweeps up to 64 splines (4096 points in all) into one mesh that shares `radius`, `taper`,
`profile`, `resolution` and `radialSegments`. The scene geometry `curve` takes one spline in its own fields or several
in `splines`, never both. A spline is `{ points | shape, closed, kind, weights, order, knots, knotMode, trim }`, and `curve(points, { kind, weights, order, knots, knotMode, trim })` is the one-spline form.

- `kind` is `bezier` (default), `poly` or `nurbs`. A poly spline is straight segments with sharp corners; each ring takes the
  direction of the segment that leaves it, so corners are not mitred. Where points repeat, a ring takes the direction of the
  nearest distinct point (trailing repeats keep the direction they arrived with); a curve whose points all coincide is an error. A NURBS spline is a cubic B-spline by default: open ones are
  clamped (they start and end on the first and last point), closed ones are periodic. `weights` holds one number above 0 per
  point (default 1); a higher weight pulls the curve toward its point.
- NURBS `order` is an integer from 2 to 8 and at most the point count (default 4, cubic; 2 follows the control polygon, 3 with
  weights draws exact conic arcs). An open NURBS takes `knotMode` `clamped` (default) or `uniform` (evenly spaced knots, the
  curve does not reach its end points), or explicit `knots`: point count plus order numbers that never decrease and rise
  between `knots[order - 1]` and `knots[count]`, where the curve is defined; repeated knots lower the smoothness there, but none repeats more than `order` times and
  `knots[count]` stays above `knots[count - 1]`. `knots`
  and `knotMode` exclude each other and do not apply to a closed spline, which is periodic. Samples spread evenly over that
  parameter range, so unevenly spaced knots do not change the sample count. Tests compare the points with the Cox-de Boor
  recursion written out from its definition.
- `shape` replaces `points` with a primitive in the XY plane, and sets `closed` and `kind` itself:
  - `{ type: 'arc', radius = 1, startAngle = 0, sweep = 3.14159, segments = 8 }`: a Bezier arc, exact to about 1e-7 of the radius;
    a sweep of 2 pi closes it. Each segment spans at most half a turn (pi), so a full circle needs `segments` of 2 or more. Angles are radians; circle segments are arcs.
  - `{ type: 'spiral', rotations = 2, startRadius = 1, endRadius = 1, height = 2, pointsPerRotation = 12, reverse }`: a helix
    along +Z, smooth through its points (a spiral staircase rail is `height` over `rotations`).
  - `{ type: 'star', points = 5, innerRadius = 0.5, outerRadius = 1, innerTwist = 0 }`: a closed poly spline of `2 * points` vertices.
- `trim: { start = 0, end = 1, length = false }` keeps the arc-length range from `start` to `end` as factors of the length, or
  as lengths when `length` is true (lengths past the end are clamped to it). `end` must be greater than `start`. A trimmed
  curve is open and gets caps, also when it was closed. Trimming a range that covers an open curve changes nothing. Trim is
  computed from the same samples every time, so raising `end` frame by frame grows the curve along the same path: that is how a
  vine grows in code.
- `grow: { name, steps = 8, value = 1 }` on a recipe curve makes that growth a motion track. The geometry is the bare root and
  each of `steps` (2 to 16) morph targets holds the curve grown that far, resampled to the same rings, so a morph track
  `{ kind: "morph", id: <name>, property: "weight", keyframes }` with values 0 to 1 grows the vine, and seeking equals playing.
  The growth runs over the spline's own trim range (a trim in factors). `value` is the growth with no track. More steps follow
  a curved path more closely; between steps the tube blends the two neighbours.

### Curves as paths

A drawn curve can drive three features by its node ID, with the field `curveId` in place of a list of points: the `curve` mesh modifier (`{ op: 'curve', curveId, axis }`), a `follow_path` constraint and a `spline` IK solver (see [agent-motion](agent-motion.md)). The path is the curve's points (not its handles) carried through the curve node's transform and its parents', so moving or editing the curve changes what follows it on the next build. The curve modifier maps the path into the space of the node that draws the mesh. A closed curve returns to its first point. An unknown ID, a node that draws no curve, a curve with several splines and `curveId` together with the point list are errors that say what to pass. A curve holds at most 64 points to be used this way.

### Mesh edges to curve

`meshEdgesToSplines(mesh, selection)` from `src/mesh.js` turns selected edges of a `MeshData` into poly splines that
`curveSet` sweeps: `[{ kind: 'poly', closed, points }]`. The selection is one of
- an edge rule of `selectEdges`, such as `{ open: true }` (boundary edges of a hole or rim), `{ angle: 45 }` or `{ along: [0, 1, 0] }`;
- `{ group, minWeight = 0.5 }`: edges whose two vertices both weigh at least `minWeight` in the vertex group;
- `{ edges: [edge indices] }`.

A loop where every vertex has two selected edges becomes a closed spline, starting at its lowest vertex and leaving toward its
lower neighbour. A chain becomes an open spline from its end or from a junction vertex (three or more edges), so a branching
selection is several splines that meet there. The order is by first vertex and does not depend on the selection order. At most
64 splines, 1024 points in one and 4096 in all; a selection past that fails and says to pick fewer edges. It is a library
call; a recipe curve takes the resulting splines in `splines`.

Not covered: trim ranges that wrap around the start of a closed curve, and reading the edges of a scene part
through MCP.

### Thickness, roll, fill and edits

A curve can get thicker and thinner along its length, roll as it goes, be filled into a flat face, and be cut, joined,
reversed, resampled and offset. These are library calls from their own addon, `@codepawlhq/crucible/addons/curve-shape`, so the modeling addon stays small; the scene `curve`
geometry and the agent tools do not take these fields yet (their schema lists a fixed set of curve fields).

```js
import { sweepCurve, fillCurve, offsetCurve, splitCurve, joinCurves } from '@codepawlhq/crucible/addons/curve-shape';

// A horn: thick at the root, thin at the tip, turning one and a quarter times on the way.
const horn = sweepCurve(
  [{ position: [0, 0, 0], radius: 0.4 }, { position: [1, 2, 0], radius: 0.3 }, { position: [2, 3, 1], radius: 0.2 }],
  { taper: [1, 0.05], twist: Math.PI * 2.5, profile: [[1, 0], [0.3, 0.45], [-0.5, 0.4], [-1, 0], [-0.5, -0.4], [0.3, -0.45]] },
);

// A sign with a hole: the first list is the outline, `holes` are closed curves inside it.
const sign = fillCurve(outline, { holes: [round], sides: 'both' });
```

`sweepCurve(points, options)` returns `{ positions, normals, uvs, indices }`.
- A point is `[x, y, z]` or `{ position, radius, tilt }` (with `handleIn` and `handleOut` for the default `kind: 'bezier'`;
  `kind: 'poly'` keeps straight segments). `radius` defaults to the option `radius` (0.05). `tilt` turns the profile about
  the direction of the curve, in radians (default 0).
- The values are interpolated linearly in the span parameter between neighbouring points. That is the equal-step parameter
  in which the samples sit, so a value is reached exactly at its point and a ring halfway along a span has the average.
  A poly curve has one ring per point.
- `taper` is 2 to 64 size factors spread over the arc length, as for `curve`; `[1, 0.2]` is a ramp from full size to a fifth.
  `twist` is the extra roll, in radians, from the start to the end of the curve.
- One ring is sized `radius(point values) x taper(length fraction)` and rolled `tilt(point values) + twist x length fraction`
  about the tangent. The frames come from parallel transport (minimum twist), so without `tilt` or `twist` the profile never
  turns by itself, also along a helix.
- A closed curve joins its last ring to its first. Its leftover twist is spread over the loop, `twist` must be a whole number of
  turns (a multiple of 2 pi) and `taper` must start and end on the same factor; otherwise the call fails and says so.
- A radius of 0 (or a taper factor of 0) at the first or last point of an open curve makes a clean point: one apex vertex
  and a fan of triangles, no cap and no zero-area faces. In the middle of a curve, or anywhere on a closed one, a size under
  0.000001 is refused with the point named, since it would pinch the tube shut.
- A bend tighter than the tube folds the inside of the bend over itself. That is not an error: the result carries
  `warnings`, an array that names the first such point (`{ code: 'bend-tighter-than-radius', point, bendRadius, radius, message }`)
  and is empty when no bend is too tight. Spread the points, lower the radius there or round the corner.
- Up to 256 points, `resolution` 1 to 256, `radialSegments` 3 to 128 (or a `profile` of 3 to 256 points) and `maxVertices`
  (250000). A sweep over the budget fails before it is built.

`fillCurve(outline, { holes = [], sides = 'front', tolerance })` fills a closed flat curve into triangles. The front faces
the right-hand-rule normal of the outline's winding (counter-clockwise seen from the front); `sides` is `front`, `back`
or `both`. Points, `[x, y, z]` and a repeated last point is dropped. The curves must be flat: the farthest point from their
best-fit plane may be at most `tolerance` (default 1e-4 of the bounding box diagonal), and a failure reports the measured
distance and the tolerance. A curve that crosses itself or another, a hole outside the outline or inside another hole is
refused, not repaired. At most 1024 points in all and 16 holes.

The edits take and return plain `[x, y, z]` lists, never change their input and are deterministic.
- `reverseCurve(points)`, `closeCurve(points)` (drops a last point that repeats the first) and `openCurve(points, { index })`
  (cuts a loop at a point; the result starts and ends there).
- `subdivideSegment(points, segment, { parts, closed })` and `splitCurve(points, fraction, { closed })`. An open curve splits
  into `{ first, second }` that share the cut point; a closed one gives one open curve.
- `joinCurves(first, second, { tolerance = 1e-6 })` joins the end of `first` to the start of `second`. Ends farther apart
  fail with the gap; `reverseCurve` turns a curve around first. A join point on the straight line between its neighbours is
  dropped, so splitting in the middle of a segment and joining again gives the original point count.
- `subdivideCurve(points, { parts, closed })` puts `parts - 1` even points into every segment, so the shape stays and the
  point count grows. `sampleCurve(points, fraction, { closed })` gives `{ point, tangent }` at a fraction 0 to 1 of the length
  (the tangent is a unit vector; at a corner it is the one of the segment that ends there).
- `resamplePoints(points, { count | step, closed })` places points at even arc length. With `step` the spacing is the nearest
  even division of the length, within half a step.
- `offsetCurve(points, distance, { closed, join = 'miter', arcSegments = 8 })` moves a flat curve sideways in its plane,
  to the left of the direction of travel for a positive distance (inward for a counter-clockwise loop). Corners that open up are mitered, cut flat past 4 distances, or
  rounded with `join: 'round'`. A distance that turns a segment inside out or makes the curve cross itself fails.
- `ribbonCurve(points, { width = 1, direction, align = 'edge', closed })` extrudes a curve of up to 256 points into a flat
  strip and returns `{ positions, normals, uvs, indices }`. `direction` is the way the strip extends (any non-zero vector);
  without it a bending curve uses its own normal, and a straight line needs one. `align: 'edge'` keeps the curve on one edge,
  `'center'` splits the width on both sides. UV u runs 0 to 1 along the length, v is 0 on the curve and 1 on the far edge. A closed
  curve repeats its first row so u reaches 1. The front of the strip faces cross(tangent, direction): for a line along +X
  extended along +Z that is -Y, so reverse the points or negate `direction` to turn it over. A line of 2 along +X with `width: 0.5` and `direction: [0, 0, 1]` gives the corners
  `[0, 0, 0]`, `[0, 0, 0.5]`, `[2, 0, 0]`, `[2, 0, 0.5]` and an area of 1.
  `sweepCurve` with `profile` and `taper` already sweeps a custom cross-section with a size ramp along the path, so those need
  nothing new. Ribbon, offset and sweep are library calls: the scene recipe and MCP do not take them, and `scene_capabilities` does not list them.
- `setHandleType(knots, indices | 'all', type)` for Bezier knots `{ position, handleIn, handleOut }`: `auto`, `vector`,
  `aligned` or `free`.
Every edit takes up to 256 points.

| Op | Call | Result |
| --- | --- | --- |
| Reverse | `reverseCurve(points)` | the same points walked the other way |
| Subdivide | `subdivideCurve(points, { parts: 2 })` | the same shape with a point added in every segment |
| Split | `splitCurve(points, 0.25)` | `{ first, second }` sharing the cut point |
| Join | `joinCurves(first, second)` | one curve; ends farther apart than `tolerance` fail |
| Resample | `resamplePoints(points, { count: 16 })` | 16 points at even arc length |
| Sample | `sampleCurve(points, 0.5)` | `{ point, tangent }` halfway along |

```js
const bent = [[0, 0, 0], [4, 0, 0], [4, 4, 0]];
sampleCurve(bent, 0.75); // { point: [4, 2, 0], tangent: [0, 1, 0] }
subdivideCurve(bent); // [[0,0,0], [2,0,0], [4,0,0], [4,2,0], [4,4,0]]
```

## Text

`text(content, { size = 1, depth = 0.2, font = 'default', align = 'left', curveSegments = 4, maxVertices })`
extrudes glyph outlines. The text lies in the XY plane with its first baseline on `y = 0`, reads along +X, faces +Z and is centred
through its depth. `"\n"` starts a new line 1.2 em lower. `size` is the em height. At most 256 characters and 16 lines.

- The bundled font is DejaVu Sans. It sets printable ASCII, Latin-1 (U+00A1 to U+00FF), Latin Extended-A (U+0100 to U+017F), every
  Vietnamese letter with its tone marks and the dong sign. Type the letter either precomposed
  or as a base letter plus a combining mark: the text is normalised (NFC) first, so both give the same bytes. The ASCII outlines are
  20 KB of data, about 7 KB gzipped; the extended letters add about 11 KB gzipped. Both load on demand with the text code and are
  never in the core, model or mesh entries. A character outside these ranges (a tab, an emoji, a CJK character) throws a `RangeError`
  that names the character, the font and the supported ranges.
- An accented letter is stored as the font stores it: the outline of its base letter and the outlines of its marks, each with its
  position. A mark that touches its letter (a hook, a cedilla) is built as its own solid beside the letter, never as a hole of it.
  `scripts/build-font.py` writes both tables from `DejaVuSans.ttf`.
- `registerFont(name, table)` (or `await registerAgentSceneFont(name, table)` from the agent scene entry) adds a font table:
  `{ unitsPerEm, ascender, descender, glyphs: { "A": [advance, contour...] } }` where a contour is `x, y, onCurve` repeated, in TrueType
  quadratic points. `scripts/build-font.py` makes a table from a TrueType file with fontTools. A glyph is limited to 128 points, a font
  to 2048 glyphs and 400000 points. The MCP never takes a font file or URL.
- Your own font file: `text("Hello", { font: { file: "fonts/MyFont.ttf" } })` builds the text from a TrueType-outline font in the scene's asset folder.
  The file must be a `.ttf`, or an `.otf` that holds TrueType (`glyf`) outlines, 8 MiB at most. It is read from the `cmap` (format 4 or 12),
  `head`, `hhea`, `hmtx`, `maxp`, `loca` and `glyf` tables; composite glyphs work. Fonts with CFF outlines (most `.otf` files), variable
  fonts, colour fonts, collections (`.ttc`) and web fonts (`.woff`) are refused with a message that asks for a TrueType-outline font. There is
  no kerning pairs are read from the file (see `kerning` below for a hand-set adjustment). The same file and text give the same bytes, and a file is parsed once per content.
  - A character the font lacks throws a `RangeError` that names it. A glyph may have 128 outline points, the limit of any registered font.
  - The path is relative to the asset folder: absolute paths, `..`, drive letters and URLs are refused. The host loads the file first:
    `await loadFontFileFromAssetFolder(assetFolder, "fonts/MyFont.ttf")` from `scripts/load-font-file.mjs` (same folder rules as every
    catalog file), or `registerFontFile(path, bytes)` from `src/font-file.js`. The parser is its own on-demand module, so no bundle that never
    loads a font file carries it.
  - Reach: the library and any host that loads the file. The MCP server does not load fonts yet, so an agent scene that names `font.file`
    gets a "not loaded" error telling it so; the tool schemas already accept the value and are unchanged.
- `curveSegments` straight pieces per outline curve (1 to 16). Rings inside an odd number of others become holes.
- Layout options, all optional; with none of them the result is byte for byte the plain layout. `size` is the em, and every
  length is in the text's own units. A bad value throws a `RangeError` that names the option, the value and the allowed range.
  - `letterSpacing` (-0.5 to 2 em, default 0) is extra advance between letters, so an n-letter line grows by (n - 1) times it.
  - `wordSpacing` (-1 to 4 em, default 0) is extra advance added to every space; a space never moves the pen backwards, so a negative value closes spaces up to nothing and no further.
  - `lineSpacing` (0.25 to 4, default 1) multiplies the 1.2 em line pitch.
  - `align` is `left`, `center`, `right`, `justify` or `flush`. The anchor is x = 0: the left edge, the middle or the right edge of each
    line. `justify` needs `boxWidth`: it stretches the spaces between words so every line but the last of a paragraph is exactly
    `boxWidth` wide. `flush` does the same for the last line too. A line with one word stays left, and without `boxWidth` both are the same as `left`.
    Neither `flush` nor `slant` works with `curve`; both are refused with a message that says so.
  - `verticalAlign` is `baseline` (default: the first baseline on y = 0), `top` (the first line's ascender on y = 0), `middle`
    (the block of lines centred on y = 0) or `bottom` (the last line's descender on y = 0).
  - `boxWidth` (0.001 to 10000) wraps each paragraph greedily at spaces. A word wider than the box stays whole on its own line.
    The mesh from `text()` carries a non-enumerable `layout` with `rows` (`text`, `x`, `width`, `baseline`, `justified`) and
    `overlongWords`. Wrapping may make at most 16 lines.
  - `kerning` is a list of `{ index, amount }` (1 to 64 pairs). `amount` (-1 to 1 em) is extra advance between the character at `index`
    and the next one, so every later letter on that line moves by `amount` and earlier ones stay. Index 0 is the first character of the text
    and a line break counts as one character; an index that is not the first letter of a pair on one line, a repeated index or an amount
    out of range throws a `RangeError` that says what to pass, such as `kerning: [{ index: 1, amount: -0.05 }]`. The bundled font carries no
    kerning pair table (only advance widths), so there is no automatic kerning: the pairs are yours to set.
    A kern at the end of a wrapped line still counts in that line's width.
  - `slant` (-1 to 1, default 0) shears every letter along x by `slant` times its height above its own baseline, so a point at height `h`
    moves `slant * h` in x (0.2 is a light italic). Heights, depths, vertex counts and line positions do not change, and side walls keep
    their normals square to the sheared surface. It works with any font and with `bevel`. There is no bold: no planar outline offset
    helper for glyph rings exists, so emboldening is not built.
  - A letter with its combining marks is never split by spacing or wrapping, and widths are advance widths (the pen travel).
  - Reach: these options are library only (`text()` from `src/text-geometry.js`). The agent scene schema for a text geometry is strict and
    lists only `text`, `size`, `depth`, `font`, `align` and `curveSegments`, so an agent cannot pass `kerning`, `slant`, `boxWidth` or any
    spacing option over MCP today, and `scene_capabilities` does not list them. `align: "flush"` is accepted as a value but does nothing
    without `boxWidth`.
- `bevel` softens the front and back rims so a title catches light. It is a depth, or `{ depth, segments }` with `segments` from 1 to 8
  (default 3). The outline of the letter keeps its size: the bounding box is the one without a bevel and the front and back faces sit
  one `depth` inside the outline, so the volume is slightly smaller. Holes (o, a, e, 8) are bevelled too and the mesh stays closed and
  outward wound. `depth` must be above 0 and below half the text `depth`. A bevel deeper than a thin stroke or a narrow gap
  allows (about 0.02 em fits every bundled letter) is halved, up to 6 times, instead of folding the outline over itself or pushing the
  rim outside the letter. The whole text uses one depth, the largest of `depth / 2^k` that every letter in it can take, so
  neighbouring letters never get different rims. The non-enumerable `bevel` on the mesh reports `{ depth, segments, appliedDepth,
  clamped }`. A glyph that cannot fit even at `depth / 64` throws a `RangeError` that names it. Without `bevel` the bytes are unchanged.
- `curve` puts one line of text on a path: `text("Hello", { curve: { points: [[x, y, z?], ...], closed } })` (2 to 1024 points,
  or a bare list of points). Each glyph keeps its shape and is placed as one rigid piece: the centre of its advance sits at its
  arc-length position and it turns to the direction of the curve there, so letters never bend. The baseline lies on the curve and
  the letters stand to the left of the direction of travel: a curve running clockwise in the XY plane puts upright letters outside
  the circle, a counter-clockwise one inside. The z of a point moves the glyph, which stays in its XY plane.
  - `align` anchors the text on the curve: `left` at the start, `center` at the middle, `right` at the end. `justify` stretches the
    spaces (at most 4 em each, so a very long curve leaves the line short of the end) and moves the glyphs so the line fills the curve; `wordSpacing` moves them too. `curveOverflow` without `curve` throws. `letterSpacing`, `wordSpacing` and `verticalAlign` work as in the layout
    options. A line break or `boxWidth` throws, because the curve is the box.
  - Text longer than the curve throws a `RangeError` with both lengths. `curveOverflow: "truncate"` keeps the leading characters that fit.
  - The mesh `layout` carries `glyphs` (`character`, `arcLength`, `position`, `angle` of every glyph), `truncated` (the shown text, or null)
    and `curveLength`. Same input, same bytes. Like the other layout options this is reached through the library; the agent scene
    schema is unchanged.
- One glyph and a word match Blender 5.2 with the same font in volume, area and bounds to 2e-5. Blender's text size unit is not the em,
  so the golden script calibrates it on the capital I. There is no kerning.

## Cloud

`cloudGeometry({ seed, puffs, width, height, flatBase, resolution })` builds a cumulus as one closed mesh: a wide base of big lobes with smaller puffs on a dome above it, joined by a smooth union and meshed by surface nets. The same record gives the same bytes. Shade it with `toon` (for example `"toon": 3`) and the lobes read as clean bands.

| Field | Default | Range | Meaning |
| --- | --- | --- | --- |
| `seed` | 1 | whole, 0 to 2147483647 | Another seed makes another cloud. |
| `puffs` | 14 | whole, 2 to 48 | Lobes in the cluster. |
| `width` | 10 | 0.5 to 2000 | Widest side in metres, centred on x and z. |
| `height` | 5 | 0.25 to 2000 | Top to base in metres, measured before the base is cut. |
| `flatBase` | 0.6 | 0 to 1 | 0 keeps a round underside; 1 cuts it flat the furthest. The base always sits on y = 0. |
| `resolution` | 48 (128 with `levels`) | whole, 16 to 96 (16 to 160 with `levels`) | Cells along the longest side; it sets the triangle count. |
| `levels` | none | 1 to 4 of `{count, sizeRatio, softness}`, 1000 lobes in all | Grows a tower: the first level is the dome layout (`count` 1 to 48 lobes), and each later level puts its lobes on the surface of the level before. `sizeRatio` (0.02 to 2) is the lobe size as a share of the first level's. `puffs` is not used with levels. |
| `upBias` | 0.5 | 0 to 1, with `levels` | 0 grows lobes in every direction; 1 never grows them downward. |
| `unionSoftness` | 0.14 (0.3 with `levels`) | 0.02 to 1 | The blend between lobes as a share of lobe radius; with levels each level blends by its own radius. Lower is tighter. |

A scene geometry takes the same fields with `"type": "cloud"` (see `scene_capabilities` `cloud`). A bad value throws an error that names the field and the accepted range. Lobes are stretched with the box, so a tall or flat cloud has taller or flatter puffs.

With `levels` such as `[{"count": 7, "sizeRatio": 1}, {"count": 60, "sizeRatio": 0.35}, {"count": 680, "sizeRatio": 0.12}]` the cloud becomes a tower covered in rounded lobes. Normals come from the gradient of the blended field at each vertex, not from the mesh faces, so toon steps follow the lobes without fine rings. Later levels find their neighbours in a grid, so 680 bumps cost little per sample; three such towers at `resolution` 128 take about 2.3 s together. A mesh over 150000 faces is refused with the resolution to pass instead.

A level may set its own `softness` (0.02 to 1, a share of its lobe radius). Without it the level takes the cloud's `unionSoftness`, so a recipe that leaves it out builds the same bytes as before. A small `softness` such as 0.1 on the last level keeps its bumps crisp while the big lobes under it stay soft at 0.5.

Three wide cumulus over a sea, each with a flat base and three levels of lobes, soft on the big ones and a little crisper on the small ones (a `softness` per level), shaded with six toon steps (`toonColors`, darkest to lightest) from blue-grey in the shade to warm white in the sun plus a sun-side silver lining (`toonRim`) and lifted sea-bounce underside (`toonBase`), are in [`recipes/cumulus-towers.json`](https://crucible.codepawl.com/recipes/cumulus-towers.json). A still of it, rendered by Crucible:

![Three cumulus towers over the sea](https://crucible.codepawl.com/recipes/cumulus-towers.webp)

The scene needs a lowered ambient light (`ambientIntensity` 0.3) so the shaded side keeps the dark tone instead of the sky's blue, a side sun (`sunRotation` 92, `sunElevation` 19) so the silver lining reads on the sun-facing edge, and a low camera below the cloud bases (`eye` at `y = 5` under bases at `y = 10`) so the lifted underside shows.

For a sky with many clouds, keep `resolution` at 48 or lower and repeat a few cloud shapes with a node's `instances` (see [agent-scene.md](agent-scene.md)) instead of building one mesh per cloud. Triangles grow with the square of `resolution`.

## Resource and precision limits

Each generator accepts at most 4096 input points. Extrusion applies that limit across its contour and holes.
Vertex estimates are checked before geometry allocation. `maxVertices` can range from 3 to 1000000.
This bounds geometry size, not total browser memory.

Account for maps, instance counts and render targets separately.
Polygon intersection validation uses quadratic edge comparisons, bounded by the input limit.
Nonfinite output, invalid normals and entirely collapsed Float32 meshes throw.
The mesh library calls check the same limits as the recipe layer and throw an error that names the parameter, the value and the range: `bevelEdges` segments 1 to 16, `loopCut` cuts 1 to 16, `subdivideMesh` levels 1 to 4, a finite `width` and `distance`, `profile` and `factor` from 0 to 1, `sharpness` from 0 to 10, a `bisectPlane` `point` and nonzero `normal`, `resampleCurve` and `resampleSamples` counts of at least 2 (closed curves: 1), and a `filletCurve` radius above 0 (a corner whose neighbour sits on it is kept sharp).
Center small geometry near the origin and place it with part transforms when working at large world coordinates.

## API choice

Plain point arrays keep profiles serializable and keep any other library's classes out of the API.
Accepting custom curve objects would let callers supply their own curve classes, but weakens input bounds.
Lathe, bevel construction and curve frames follow the formulas Three.js used before, so those outputs are unchanged. Extrusion caps use an ear-clipping triangulation of the addon's own, so a cap can be split along different diagonals than before, with the same area, volume and bounds.

Mesh edits select and shape points and faces with JSON field expressions, never code; see [field expressions](mesh.md#field-expressions).

