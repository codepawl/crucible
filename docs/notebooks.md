# Crucible in a notebook

Open [the notebook](https://github.com/codepawl/crucible/blob/main/examples/notebooks/crucible-notebook.ipynb) in Colab, Kaggle or a plain Jupyter notebook, run it top to bottom and you get a 3D scene you can orbit inside the notebook and a PNG that Crucible renders on the notebook's graphics card.
On a machine with no card the render still works, in software.

On Colab, open the notebook from GitHub (File, Open notebook, GitHub tab) and pick a T4 runtime first. On a Colab T4, Chromium launched with the flags a render job uses reported `ANGLE (NVIDIA Corporation, Tesla T4/PCIe/SSE2, OpenGL ES 3.2)`, and the `gpu` job finished.

The notebook has four cells.

## 1. Set up

It finds out where it runs (Colab, Kaggle or plain Jupyter), then installs what is missing:

- Node 20.19 or later, only when the machine has none. It is unpacked inside the work folder, so it needs no admin rights.
- Crucible from npm, and a Chromium from Playwright. Set `CRUCIBLE_BROWSER` to an installed Chrome to skip the Chromium download.
- On Linux with an NVIDIA card, a vendor file that lets Chromium find the card's EGL library, and the library folder on `LD_LIBRARY_PATH`. The notebook looks in the usual library folders, so it does not depend on one path.

The npm package is the latest release. A feature added after that release needs a newer version: set `CRUCIBLE_PACKAGE` to a version such as `@codepawlhq/crucible@0.28.0` or to a tarball before you run the cell. A headless graphics card needs the render job change from #3809: with an older release the setup cell says so and the render uses software.

## 2. Look at the scene

The cell writes a small scene recipe, packs it with [`crucible pack`](https://github.com/codepawl/crucible/blob/main/docs/pack.md) and shows it in a frame inside the notebook.
The page is built as one block of text (each script chunk becomes a `data:` URL named by an import map), so there is no server and no open port, which is what Kaggle needs.
Your own browser draws it, with WebGPU where your browser has it.

## 3. Render a PNG

The cell starts `crucible-mcp` and calls it from Python with the `mcp` package: `scene_create`, then a `scene_render_submit` image job, then `scene_render_result`.
It asks for `backend: "gpu"` when the machine has a card and `backend: "cpu"` when it has none.
The PNG shows inline.

## 4. Which renderer drew it

The last cell prints the backend the job ran and whether the browser fell back to software. A `gpu` job that lands on software stops with an error, so a finished `gpu` job means a graphics card drew the picture.

## What works where

| | Colab with a GPU | Kaggle with a GPU | Plain Jupyter |
| --- | --- | --- | --- |
| Interactive view | yes, drawn by your own browser | yes, same | yes, same |
| WebGL render job on the notebook GPU | yes (T4 measured) | untested on a real kernel | yes on macOS, Windows and a Linux desktop; on a headless Linux machine with an NVIDIA card, the same EGL path as Colab |
| WebGPU on the notebook GPU | no, the machine mounts only the compute part of the driver and Chrome gets a software adapter | no, same reason expected | follows the machine |
| Render without a GPU | yes, in software | yes, in software | yes, in software |

The Kaggle column comes from the code path only: it has no port forwarding, so the view uses no server, and the notebook searches the usual library folders for the NVIDIA EGL library. It has not been run on a real Kaggle kernel.

## Chrome flags from the environment

`CRUCIBLE_CHROME_ARGS` adds flags to the browser a render job starts, for example `--no-sandbox`, which a root user on Colab needs.
Separate flags with spaces. At most 16, each starting with `--` and at most 200 characters; anything else stops the server with an error that says what to pass.
Only the person who starts the server sets it; no tool argument can.

On a headless Linux machine (no `DISPLAY`) with the NVIDIA EGL library installed, a `gpu` job adds `--use-angle=gl-egl --use-gl=angle` by itself. macOS, Windows, a Linux machine with a display and the `cpu` backend keep their flags.
