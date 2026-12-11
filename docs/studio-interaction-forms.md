# Studio interaction forms

A feature has a form: the way a person reaches it. This page lists the form of every Studio feature and why that form fits, so a person looking for a feature knows where to look, and a new feature picks a form that matches the ones around it.

| Form | What it is | Studio example |
| --- | --- | --- |
| `tool` | Owns the pointer until another tool is chosen. | Select, Move, Rotate, Scale |
| `toggle` | A state that is on or off and that every tool obeys. | The grid, the panels |
| `mode` | Changes what the whole editor edits. | Object mode, edit mode, the vertex, edge and face select modes |
| `operator` | A one-shot command from a key or a menu, possibly with a held interactive phase. | Duplicate, Delete, Undo, G R S while held |
| `modifier` | A non-destructive step in a stack. | The Modifiers tab: Subdivision, Mirror, Twist, Displace and the rest |
| `setting` | A stored choice from a menu. | The keymap, the navigation gizmo |
| `panel` | A place that shows properties. | Properties, Scene list, Timeline |

A cell with two forms joins them with ` + `, as in `tool + operator` for Move, which is a rail tool and a key.

## How to pick a form

Pick the form by how a person reaches the feature:

- A thing they keep doing with the pointer is a `tool`.
- A state they leave on while doing other things is a `toggle`.
- A different thing being edited is a `mode`.
- A single action is an `operator`, with a key and a menu entry.
- A choice they rarely change is a `setting`.
- A value they read or type is a `panel` field.

## How to write a row

- Name the feature, its form, where it lives and why that form fits.
- `Where` is a code or doc anchor. A row for a rail tool (`STUDIO_TOOLS` in `src/studio-templates.js`) carries its id there, such as `tool:translate`, and its form contains `tool`.
- `Reason` says in plain words why the form fits. It is never empty.
- Add or update the row in the same pull request that changes the feature. `tests/studio-interaction-forms.test.js` checks the rail tools, the form words and the reasons on every unit pass.

## Tools and transform

| Studio feature | Form | Where | Reason |
| --- | --- | --- | --- |
| Select | tool | `tool:select`, `src/studio-templates.js:1`, `src/studio-keymap.js:21` | The pointer picks objects until another tool is chosen. Q selects it and a plain click also picks, so one tool covers every pick. |
| Move | tool + operator | `tool:translate`, `src/studio-keymap.js:22`, `src/studio.js:1935`, `src/studio.js:4660` | The rail tool shows handles. The G key is the same action as an operator: it picks the object up under the pointer with no handle to aim at. |
| Rotate | tool + operator | `tool:rotate`, `src/studio-keymap.js:23` | Same as Move: handles from the tool, a held phase from the R key. |
| Scale | tool + operator | `tool:scale`, `src/studio-keymap.js:24` | Same as Move: handles from the tool, a held phase from the S key. |
| Measure | tool | the ruler button on the rail, `src/studio-measure-tool.js`, `src/studio-features-wiring.js` | A person keeps clicking points in the viewport until they pick another tool, so it owns the pointer. The kind (Distance, Angle, Thickness) is a choice in its box, and what it draws is a sketch that never enters the scene. |
| Pen | tool | the pen button on the rail, `Shift+P`, `src/studio-pen-tool.js`, `src/studio-pen-curve.js`, `src/studio-features-wiring.js` | A person keeps clicking points in the viewport until they finish, so it owns the pointer. The curve is a sketch until Enter, a double click or the Finish button, and then it is one undo step that adds and selects a curve and leaves the tool. |
| Snapping | toggle + setting | the magnet on the rail, Shift+Tab, `src/studio-snapping.js`, `src/snap-targets.js` | A state every transform obeys; the target (Increment, Vertex, Edge, Edge centre, Face, Face centre) is a setting of that state. |
| Pivot of a rotation or scale | setting | the Pivot button of the transform bar, `src/studio-pivot.js` | A stored choice of the point several selected parts turn or grow around (active part, selection centre, average of origins, each part's origin). It changes what Rotate and Scale do with a selection of two or more, so it sits beside Orientation and Snapping in the bar and is not a tool of its own. |
| Add primitive | operator | `src/studio.js:1375` | One action that drops a shape in at a default size. |
| Edit curve | mode | the Edit curve button on the Pen bar; `src/studio-curve-edit-tool.js`, `src/studio-curve-edit-math.js` | Moving points and handles is a stretch of pointer work on one selected part, with its own keys (Delete, Esc), so it is a mode inside the Pen and not a panel or one-shot command. It adds no key of its own (`P` is Separate in mesh edit mode) and its document key listener exists only while it is open. Each drag, insert, delete or Closed toggle is one undo step. |
| Add menu | operator | `src/studio-keymap.js:26`, `src/studio-templates.js:5` | Shift+A and the rail button open the same menu of eight mesh shapes, 3D text and three lights. |
| Measure readout | panel | `src/studio.js:2064` | The size of the selected object is a value to read, so it sits in a panel and owns no pointer. |
| Size fields | setting + toggle | `src/studio-size-fields.js`, the Size rows under Scale in the node panel | A person types a length such as 120 mm and presses Enter, a stored value like the rows around it, so it is a field in the panel and owns no pointer. Keeping the proportions is a state that stays on while they work, so it is a lock toggle beside the title. |
| Axis lock | operator | `src/studio-keymap.js:65` | X, Y and Z are the held phase of G, R and S. The key locks to the object's own axis and the same key frees it. |

## Selecting, view and display

| Studio feature | Form | Where | Reason |
| --- | --- | --- | --- |
| Select all, none, invert | operator | `src/studio-keymap.js:32-35` | One action on the whole selection, in object mode. Hidden objects stay out of Select all and Invert. |
| Object mode and edit mode | mode | `src/studio-keymap.js:51`, `src/studio.js:4506` | Tab changes what the whole editor edits, so every tool and panel follows it. Works on a mesh or any shape of the Add menu, which Tab turns into a mesh. |
| Vertex, edge and face select | mode | `src/studio-keymap.js:59-61`, `src/studio.js:1952` | The pick kind changes what a click selects for the whole edit session. One at a time. |
| Click and Shift+click pick | tool | `src/studio-mesh-edit.js:198`, `src/studio.js:3514`, `src/studio.js:4374` | Part of the Select tool: Shift or Ctrl toggles an object and makes it active, and a click on empty space clears. |
| Hide and show all | operator | `src/studio-keymap.js:36-37`, `src/studio.js:1466`, `src/studio.js:3529` | H and Alt+H are single actions. Each Scene row also has an eye for one object. |
| Frame selected | operator | `src/studio-keymap.js:43` | One action on the camera, on F or period. |
| Orbit, pan, zoom | operator | `src/studio.js:4311`, `src/studio.js:4405` | The view moves while a drag or the wheel is held, and every tool keeps working. Left drag on empty space orbits too. |
| Front, right, top view | operator | `src/studio-keymap.js:44-46`, `src/studio.js:2036` | Each view is a single jump of the camera, from a key or a chip. |
| Perspective or orthographic | operator | `src/studio-keymap.js:47`, `src/studio.js:2043` | One switch of the projection, from a key or the pill on the viewport bar. |
| Navigation gizmo | setting | `src/studio.js:1188`, `src/studio.js:2056` | A stored choice made once in Settings, not a state a person flips while working. |
| Grid | toggle | `toggle:grid`, `src/studio.js:1976`, `src/studio.js:1505` | A state every tool obeys. The rail button, the View menu item and a Settings row show the same state. |
| Mesh overlays: face orientation, normals, mesh statistics, seams and sharp edges | toggle | View menu entries, `src/studio-mesh-overlays.js` | Four states a person leaves on while checking a model, like the grid: each is a View menu toggle, off by default and kept in the browser. |
| Local view | toggle | View menu entry and `/`, `src/studio-local-view.js` | A view state a person turns on while working: it shows only the selected parts and frames them, and a bar at the top of the viewport names it and takes it off. It never enters the scene, the history or a saved file. |
| Clip region | toggle | View menu entry and `Alt+B`, `src/studio-clip-region.js` | A view state a person turns on to keep only what lies inside a box they drag in the viewport; the bar names it and clears it. Four view-only clip planes carry it, so the scene, the history and saved files are untouched. |
| Statistics readout | setting | `src/studio.js:1189`, `src/studio.js:2064` | The camera and size readout is a stored choice in Settings. |
| Show or hide the panels | toggle | `toggle:toggleDocks`, `src/studio.js:1975`, `src/studio-keymap.js:48` | A state of the layout. The rail button and the N key flip the same state. |
| Export workspace | mode | the Export tab, `src/studio.js`, `src/studio-export.js` | One action per export. The scene is read-only and navigation is off there, because the viewport shows exactly the saved shot. |
| Mesh file import step | setting | `src/studio-mesh-import-dialog.js`, `src/studio-import.js`, `src/studio-features-wiring.js` | A choice made once per file, because an OBJ, STL or PLY does not say what unit it was written in. The step shows the size the mesh gets in the scene unit under the unit and up axis choices, so a wrong unit is plain before the mesh lands. A PLY with no faces is a splat and skips it. |
| Mesh file export unit and up axis | setting | `src/studio-export.js` (the Model group), `src/studio-features-wiring.js` | Two choices that appear in the Model group only for OBJ, STL and PLY. The unit starts as the scene unit until you pick one; a GLB has neither. |

## Object mode operators

| Studio feature | Form | Where | Reason |
| --- | --- | --- | --- |
| Duplicate | operator | `src/studio-keymap.js:29`, `src/studio-controller.js:2392` | A single action on the selection. The copy shares the same geometry; edit mode gives it its own on entry (`src/studio-mesh-edit.js:245`). |
| Duplicate linked | operator | `src/studio-keymap.js:29`, `src/studio-controller.js:2392` | There is one duplicate command and it is the linked kind, so one key covers both. |
| Delete | operator | `src/studio-keymap.js:30` | A single action on the selection. It deletes at once and undo brings it back. |
| Clear location, rotation, scale | operator | `src/studio-keymap.js:38-40` | Three single actions, Alt+G, Alt+R and Alt+S. |
| Parent and clear parent | panel | `src/studio.js:2113`, `src/studio.js:2121` | A dropdown in the Object panel: parent is a value of the object, so it is edited where the other values are. |
| Rename | operator | F2, double click on a list row, one click on the file name; `src/studio-name-editor.js` | One action that turns the name into an edit field in place. |
| Copy and paste | operator | `src/studio-keymap.js:27-28` | Two single actions on the selection, Ctrl+C and Ctrl+V. |

## Edit mode

| Studio feature | Form | Where | Reason |
| --- | --- | --- | --- |
| Move picked vertices, edges and faces | tool | `src/studio-mesh-edit.js:562`, `src/studio.js:1943` | The Move tool shows handles on the pick and owns the pointer, the same tool as in object mode. Up to 4,096 vertices at a time. |
| Proportional editing | toggle | `src/studio-proportional.js:36`, `src/studio.js:4706`, `src/studio-keymap.js:65` | A state the held move obeys: O or the rail button turns it on, a popover sets the falloff curve and size, and the wheel sets the size while a move is held. It is not a tool of its own. |
| Make face or edge, fill, grid fill, bridge, subdivide, symmetrize | operator | `F`, right click or Mesh tools menu; `src/studio-mesh-tools.js`, `src/studio-mesh-menus.js` | Single topology actions on the selection (or the whole mesh for Symmetrize) that write one edit-log entry and one undo step. |
| Bevel and loop cut | operator | `Ctrl+B`, `Ctrl+R`, Mesh tools menu; `src/studio-mesh-bevel-loop.js` | Interactive operators in edit mode: Bevel sets width by pointer drag and segments by wheel or `+` / `-`, Loop cut picks an edge ring on hover, sets cuts by wheel or `+` / `-` and slides on click, each writing one edit-log entry and one undo step. |
| Slide, knife, crease, seam, sharp, connect, rip, recalculate normals | operator | `Shift+V` / `GG`, `K`, `Shift+E`, `J`, `V`, `Shift+N`, Mesh tools menu; `src/studio-mesh-tools.js`, `src/studio-mesh-bevel-loop.js` | Hard-surface editing operators in edit mode: Slide and Knife run an interactive viewport preview phase (`Z` flips cut-through on Knife), and the edge or face commands act once on the selection, each writing one edit-log entry and one undo step. |
| Sculpt mode | mode | `B` in normal mode, `src/studio-sculpt-mode.js` | Changes how the viewport edits the selected object: pointer drags paint live brush strokes (`draw`, `clay`, `inflate`, `smooth`, `grab`, `pinch`, `crease`, `flatten`, `scrape`, `mask`) with a one-row brush bar (brush picker, Size, Strength, Falloff, Sym, Done) and side panel sections for the rest, and commit each stroke as one atomic edit-log entry and undo step. |
| Sculpt stroke options and brush presets | panel | `Stroke` section of the Object tab in Sculpt mode, `src/studio-sculpt-stroke-panel.js` | A popover opened from one button of the Stroke section, so the bar gets no taller: Spacing and Stabilise sliders, two auto-mask toggles and a preset list with a save, rename and delete menu. It is a panel because these settings change how the same drag lays down dabs and are set once per brush, not on every stroke; Escape or a press outside closes it. Settings follow the brush; a stroke is still one undo step. |
| Sculpt radial symmetry | setting | `Radial` in the Stroke section of the Object tab, `src/studio-sculpt-radial.js` | A setting of sculpt mode that repeats each stroke around the X, Y or Z axis a chosen number of times (2 to 64): a select for Off or the axis and a count stepper that shows once an axis is chosen. It is a setting beside the stroke options because it changes what the same drag lays down and is set once, not per stroke; a brush preset stores it, and each stroke is still one undo step. |
| Sculpt surface brushes | tool | `Clay Thumb`, `Boundary` and `Color` in the sculpt brush picker, `src/studio-sculpt-surface-brushes.js` | Three more brushes of the same sculpt tool, chosen like the others; their Border select and colour picker sit in the Stroke section. A tool rather than a setting because each one is a different thing a drag does: Clay Thumb pushes and flattens material along the drag, Boundary moves the open border of a mesh, Color paints vertex colour. Boundary shows a Border select (Bend or Expand) and Color a colour picker, each only while its brush is chosen; each stroke is one undo step. |
| Sculpt gestures | setting | `Gesture`, `Action` and `Front faces` in the Gesture section of the Object tab, `src/studio-sculpt-gestures.js` | A setting of sculpt mode that changes what a viewport drag does: with a shape chosen, the drag draws a box, lasso or line and applies Mask, Clear mask or Face set to the faces under it on release, instead of painting a brush stroke. It is a setting beside the brush settings because the drag is the same gesture and Off returns to the brush; Mask, Clear mask and Face set commit one undo step. |
| Sculpt Refine tool | tool | `Refine` row, `Edge length` field and `Collapse short edges` switch in the Topology section of the Object tab, `src/studio-sculpt-detail.js` | A tool of sculpt mode rather than a brush, because a click does not move the surface, it adds or removes triangles under the brush circle. While it is on, a click or a drag writes `detail` entries (one per spot, spaced by the brush size) into one `sculpt` edit, one undo step; choosing a brush turns it off. The size and the switch are options of the tool, so they sit in its section. |

## Panels, animation and keys

| Studio feature | Form | Where | Reason |
| --- | --- | --- | --- |
| Scene list | panel | `src/studio.js:1806`, `src/studio.js:3522`, `src/studio.js:3529` | A tree by parent, an eye per row, a search filter and a right click menu. It shows what exists and picks it. |
| Lock toggle | toggle | `src/studio-lock-toggle.js`, a button on each Scene list row | A state that stays on while a person works elsewhere: a locked part cannot be changed by agent calls, and the lock covers its children. A row under a locked part shows a dimmed lock that names the part and cannot be clicked. It is one undo step. |
| Collections tree | panel + operator | `src/studio-collections-panel.js`, the Collections panel under the Scene list | A person looks at the grouping, so it is a panel: a tree with a fold button, an eye and a count per collection. Moving a part is a single action with a drag and a keyboard menu (M on a row), so it is an operator, and each edit is one undo step. |
| Properties | panel | `src/studio.js:2091`, `src/studio-properties.js` | Object, Material, Look and Camera tabs hold the values of the selection. |
| Materials | panel | `src/studio.js:1810`, `src/studio.js:2367` | A Material tab that starts with a row of colour swatches (a click opens a colour picker): a material is a value of an object, so it is picked and edited with the other values. |
| Auto keying | toggle | `src/studio.js:2450`, `src/studio-controller.js:2816` | A state that every edit obeys: while it is on, each change writes a keyframe. |
| Insert keyframe | operator | `src/studio-keymap.js:49` | One action on the selection, on I and K. |
| Timeline | panel | `src/studio.js:2452`, `src/studio-keymap.js:50` | A scrub bar in the bottom panel shows time. Play is a key, Space. |
| Undo and redo | operator | `src/studio-keymap.js:41-42`, `src/studio-controller.js:645` | Single actions, 32 steps deep. The rail buttons and Edit menu items call the same operator. |
| Keymap | setting | `src/studio-keymap.js:319` | A stored choice made once in Settings: the default keys or another keymap preset. |
| Number pad | setting | `src/studio-numpad.js`, `src/studio-settings.js`, `src/studio-setup.js` | A stored choice in Setup and Settings > Keyboard that switches view keys between the number row and the number pad, with a one-time notice when a number pad key is pressed while off. |
| Keyboard shortcuts | panel | Help menu, the ? key; src/studio-help.js | A sheet to read, built from the active keymap. |
| Documentation | operator | Help menu | One action that opens the guide. |
| Settings | panel | Edit menu > Settings, Ctrl+, `src/studio-keymap.js:55` | One place for preferences, in sections with an icon each, so a person finds a choice by its section. |
| Motion | setting | `src/studio-preferences.js`, `src/studio-settings.js` | A stored choice made once: follow the system or reduce Studio's own motion. |
| Zoom direction | setting | `src/studio-preferences.js`, `src/studio-settings.js` | A stored choice made once for which way the wheel and a pinch zoom. |
| Account | panel | Settings > Account, `src/studio-account.js` | Shows who is signed in and the host's sign-in and sign-out actions in one section; Studio holds no token. |
| Keyboard settings | panel | Settings > Keyboard, `src/studio-keyboard-settings.js` | Every shortcut of the preset by area, a filter above, a warning on a clash and Reset shortcuts with a confirm that defaults to Keep; nothing leaves the panel until a key is chosen. |
| Each key binding | setting | Settings > Keyboard, `src/studio-key-overrides.js` | A stored choice per preset and action: click the key, press the new combination; Esc cancels, Backspace clears, Swap or Cancel settles a clash, the row's reset returns the preset key. |
| History | panel | `src/studio.js` (the History card in the right column), View > History, Edit > History | A log of the edits that stays on screen beside Properties: a viewer of a recording follows it downward, and the person editing steps back or forward from it. A tab of Properties would be swapped out when the selection changes tabs, so it is its own card, shown and hidden by a toggle. |
| Editor drawer | panel | `src/studio-editor-drawer.js` (the bottom bar of the viewport: Nodes, UV Editor, Map Viewer, Assets, Paint, Anim Pro, Grease Pencil, Sequencer) | Wide 2D, node and timeline editors need horizontal space, so they live in a collapsible, resizable bottom split drawer (`Ctrl+Space` maximizes) instead of competing with the narrow Properties column. |
| Assets | panel | `src/studio-asset-browser.js` (drawer tab, Build workspace) | One list of what a scene can place, grouped by source and category, with a search box. Arrow keys, Home and End move, a letter typed on a row goes to the search box, Enter or the Add button places at the origin, and a drag into the viewport shows a drop preview on the surface or ground under the pointer and places there as one undo step. Escape or a drop outside the viewport cancels. |
| Texture paint stroke | tool | Paint tab, Texture Paint, Base Color channel, Brush tool (`src/studio-paint-strokes.js`) | A brush needs the pointer on the object, so a drag in the viewport paints while the Brush is chosen and a drag that misses the object still selects and orbits. Each drag saves one stroke into the material, so it is one undo step named Paint stroke, and the paint is saved and exported with the scene. The Paint onto switch (Texture, Vertex colors) sends the same drag to the mesh instead (`src/studio-vertex-paint-strokes.js`): one `vertex_color` brush edit per drag, one undo step, no UVs needed. |
| Viewport mode switcher | mode | `src/studio-mode-switcher.js` (first control of the transform bar: Object, Edit, Sculpt, Paint, Draw) | Mode determines how pointer drags and the left tool strip behave, so one switcher at the top of the viewport exposes every mode in one place without hiding Sculpt or Paint behind keys. |
| UV island pin | operator + setting | the UV tab, Pins card (`src/studio-uv-pins.js`) | Pinning marks an island that later layout steps must not move; it is a state on the object, not a one-shot edit, so it is a node property that save and load keep and undo reverts. |
| Modifier stack | modifier + panel | the Modifiers tab, Add Modifier… in the right-click menu; `src/studio-modifier-panel.js`, `src/studio-modifier-catalog.js` | Each modifier is a step the mesh keeps under it: it can be turned off, reordered, edited or applied later, so it lives in a stack and not as a one-shot edit. The Add Modifier menu groups the 32 kinds as Generate, Deform, Normals and UV so a long list stays easy to scan. |
| Agent | panel | `src/studio-agent-chat.js` (the Agent card at the foot of the right column), View > Agent, Alt+M | A conversation with an agent the host runs stays on screen while the person works on the scene, so it is a card of its own under Scene, Properties and History, not a dialog that hides the viewport. It exists only when the host offers a chat, and it is hidden and shown by a toggle, like History. |
| Scene unit | setting | the Scene unit row of the Render tab; `src/studio-properties.js`, `src/studio-units.js` | The unit belongs to the scene (`output.units`), so it is saved with the file and one undo step restores it, unlike the Settings unit, which is a personal default that a scene's own unit overrides; Auto removes the scene unit. |
| Print check | panel | the Print check tab (Build workspace only); `src/studio-print-check.js` | Measuring walls on a large mesh takes a moment, so it runs only when the person presses Check and shows the panel's busy state. The result is a list to read and act on beside the viewport, which is why it is a panel and not a one-shot menu command. |
| Select by (problems, direction, sharp, similar, loop, ring, linked, pattern) | operator | Mesh tools menu, Select by…; `src/studio-mesh-select-entries.js`, `src/studio-mesh-menus.js` | A selection rule runs once on the edited mesh and leaves a plain selection, so it is a one-shot menu command and not a panel or a mode. Rows dim with a reason when the mode or the selection does not fit; Shift adds. The rule options stay at the library defaults because Studio has no panel that reopens them. |
| Mesh problems | panel | the Mesh problems tab (Build workspace only); `src/studio-mesh-problems.js` | The list is something to read and act on beside the viewport, so it is a panel and not a one-shot command. It checks only while the tab is open, a moment after the mesh stops changing, so the viewport never waits for it. A row selects the problem in Edit mode, so the list and the highlight stay in view together. |
| Face rule | panel | the Face rule tab (Build workspace only); `src/studio-face-rule-tab.js` | Describing a pick is something to read, copy and attach while the faces stay selected in the viewport, so it is a panel beside it and not a one-shot menu command. The action only reads the selection: no recipe change and no history entry. |

| Timeline dock and ruler scrub | panel | the bottom dock of the Animate workspace; `src/studio-timeline-dock.js` | Time is something a person drags, so the whole ruler is the control, not a thin slider: pressing or dragging anywhere on it scrubs, with pointer capture so the drag survives leaving it. The dock is a panel docked to the bottom edge (the viewport shrinks) because keys and lanes need the full width while the scene stays in view; its top grip resizes it, between 160 px and 60 percent of the window, and the height is remembered.
| Timeline key drag and box select | operator | the lanes of the Animate dock; `src/studio-timeline-rows.js`, `src/studio-timeline-key-drag.js` | Retiming is something a person does with the hand, so keys are dragged where they sit: drag empty lane space for a rectangle over any rows, drag one selected key to move them all by whole frames (Alt for free time), with a `+12 f` readout and Esc to cancel. Hit targets are 20 px wide around an 11 px diamond. One drag is one undo step. |
| Timeline row show and lock | toggle | the end of each Animate lane row; `src/studio-timeline-row-toggles.js` | A fixed column of 24 px icon buttons, so they line up down every row: the eye shows or hides a part, the lock freezes its keys against the timeline. A locked row looks dim and says why when an action is refused. The lock holds every key a person writes: no key of a locked part, or of a locked channel, is added, moved, deleted, retimed or reshaped from the timeline, the scrub bar, Add key, Anim Pro Key selected, the property panel key buttons or the curve and sheet editors. Each refusal leaves the scene and the undo stack as they were and says why in the status line. With Auto-key on, moving a locked part still moves it, writes no key, and the status line says so once per drag. Agent edits, undo and redo are not held by the lock, and undo and redo of an earlier key edit still work while the row is locked. A lock follows the part: deleting the part drops its lock, so a new part with the same name starts unlocked. The lock is a view setting that stays through selection changes and workspace switches, is not saved in the scene and is not an undo step. The mute button sits between the eye and the lock: on a channel row it sets `muted` on that track, on a part's summary row it sets it on all the part's tracks (aria-pressed is `mixed` when only some are muted). A muted row draws its keys dimmed and its part holds its base value in playback, previews, renders and the GLB export, while the keys and the clip length stay. Muting is a recipe edit and one undo step; a locked row refuses it with the lock sentence. |
| Groom brush | toggle with brush settings | the "Groom hair with a brush" button on the Particles card of a hair object, Physics & Rig tab; `src/studio-groom-brush.js` | Shaping hair is a drag on the strands themselves, so the brush is a mode that the hair card switches on and the viewport then obeys, like the paint brush, and not a one-shot command. It adds no tab: the controls sit with the hair they shape, and a click that misses the hair still selects as before. The brush kinds are comb, cut, length, puff, smooth, pinch, add (grows new strands on the skin under the brush) and slide (moves roots along the skin, keeping each strand shape); a hair system keeps up to 256 strokes. |
| Variant tray | panel | the strip at the bottom of the viewport, centred in the free space, shown only while the agent holds variants; `src/studio-variant-tray.js` | The agent's variants are a choice for the person, so each is a small labelled picture with Look, Keep and Discard: Look shows the picture over the viewport and leaves the scene and undo alone, Keep is one undo step, Discard hides it on this page. With no variants nothing is drawn. |
| Part display, selectable and render | setting | the Render & Display section of the Object panel, first three rows; `src/studio-object-extras-ui.js` | Display is a choice of three (Textured, Wire, Bounds), so it is a select, and Selectable and Show in renders are on or off, so they are switches; all three are rows of the one list that already holds Holdout, in the same row layout. A change applies the `set-display` operator to the whole selection, which is one undo step, and a selection that differs shows Mixed. |
