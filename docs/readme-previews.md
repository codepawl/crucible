# Rebuild the README pictures

Three of the README pictures (`public/previews/*.webp`) come from one command, so they can be refreshed whenever the look changes. The other pictures (`hero-teahouse`, `feature-hydro-sweep`, `feature-lighthouse-beam`, `feature-port-sweep`, `showcase-lighthouse`) stay as published files.

```sh
node scripts/render-readme-previews.mjs                       # all three, written to public/previews
node scripts/render-readme-previews.mjs showcase-port         # only this one
node scripts/render-readme-previews.mjs --preview artifacts/readme-previews --pairs artifacts/readme-pairs
```

`--preview <folder>` writes small, low-quality renders there instead of `public/previews`. `--pairs <folder>` also writes `readme-<name>-pair.png` for a still, or `.mp4` for a clip, with the published picture on the left and the new one on the right. `--help` lists the rest.

What each picture is built from (the table is `scripts/readme-previews-plan.mjs`):

| Picture | Source | Tool |
|---|---|---|
| `showcase-hydro`, `showcase-airport`, `showcase-port` | `public/showcase/<name>/scene.json` | `scripts/render-media.mjs` |

- A still is drawn twice as wide and tall as it is published and shrunk with a Lanczos filter (`STILL_SUPERSAMPLE`). It measured sharper than drawing at the published size: on the airport still the Laplacian variance of the 1280 wide result went from 248 to 374, and the strongest edges from 121 to 144.
- A clip keeps the frame count of the file it replaces and stays under that file's size: the encoder lowers the WebP quality until it fits, and stops with an error when even the lowest quality is too big.
- Run it when no other job holds the GPU.
