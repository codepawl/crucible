// #3111: a normal map that holds a sub-pixel bevel (the rim of a mapped sphere) made every light sparkle once per pixel along the
// silhouette of a metal surface. The pixel test draws such a sphere in headless Chrome (SwiftShader on CI, whatever GL Chrome gets on a
// developer machine) and counts the bright rim pixels. It skips where Chrome cannot start on a developer machine and fails on CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVertexShader, createFragmentShader, TANGENT_FEATURE } from '../src/shaders.js';
import { withDevServerPage } from './helpers/dev-server-browser.js';

const FADE = 'normalMapSpecularFade';

// Measured on this scene (Chrome on Metal): 129 rim pixels without the fade, 25 with it. The limit sits between the two, below half of the unfixed count.
const MAXIMUM_SPECKLE_PIXELS = 60;

test('a shader without a normal map carries none of the specular fade code', () => {
  for (const features of [[], ['baseMap'], ['metallicRoughnessMap', 'occlusionMap']]) {
    assert.equal(createFragmentShader(features).includes(FADE), false, `features ${features.join(',') || 'none'}`);
  }
});

// Draws metal spheres whose normal map is a disc of sphere normals with a one-texel bevel, lit by three point lights, and returns the
// rim pixels (a ring from 5 px inside to 1 px outside the silhouette) whose luminance is more than 25 above the median of their 5x5 neighbourhood.
async function countRimSpeckle(page, margin = 25, roughness = 0.25) {
  return page.evaluate(async ({ brightnessMargin, roughness }) => {
    const { grid } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    const TEXELS = 256;
    const DISC_RADIUS = 120;
    const map = document.createElement('canvas');
    map.width = TEXELS;
    map.height = TEXELS;
    const context = map.getContext('2d');
    const pixels = context.createImageData(TEXELS, TEXELS);
    for (let row = 0; row < TEXELS; row++) {
      for (let column = 0; column < TEXELS; column++) {
        const x = (column + 0.5 - TEXELS / 2) / DISC_RADIUS;
        const y = (TEXELS / 2 - row - 0.5) / DISC_RADIUS;
        const radius = Math.hypot(x, y);
        let normal = [0, 0, 1];
        if (radius <= 1) normal = [x, y, Math.sqrt(Math.max(1 - radius * radius, 0.0025))];
        const length = Math.hypot(...normal);
        for (let channel = 0; channel < 3; channel++) pixels.data[(row * TEXELS + column) * 4 + channel] = Math.round((normal[channel] / length * 0.5 + 0.5) * 255);
        pixels.data[(row * TEXELS + column) * 4 + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    const SIZE = 128;
    const canvas = document.createElement('canvas');
    canvas.style.width = `${SIZE}px`;
    canvas.style.height = `${SIZE}px`;
    document.body.append(canvas);
    const metal = { tag: 'surface', color: [0.9, 0.9, 0.95], metallic: 1, roughness, emission: 0, normalMap: { image: map, colorSpace: 'linear', minFilter: 9987, magFilter: 9729 } };
    const quad = { name: 'mapped sphere', geometry: grid(1), matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: metal };
    const sky = [0.05, 0.05, 0.06];
    const environment = {
      skyTop: sky,
      skyBottom: sky,
      lightDirection: [0.3, 0.5, 1],
      pointLights: [{ position: [-1.5, 1.5, 2], intensity: 12 }, { position: [1.5, 1.5, 2], intensity: 12 }, { position: [0, -2, 2], intensity: 12 }],
    };
    const renderer = new CrucibleRenderer(canvas, [quad], { samples: 1, pixelRatio: 1, ground: false });
    renderer.resize();
    const frame = { eye: [0, 0, 1.43], target: [0, 0, 0], fov: 40, environment };
    renderer.render(frame);
    renderer.render(frame);
    const raw = new Uint8Array(SIZE * SIZE * 4);
    renderer.context.readPixels(0, 0, SIZE, SIZE, renderer.context.RGBA, renderer.context.UNSIGNED_BYTE, raw);
    const luminance = (x, y) => {
      const offset = ((SIZE - 1 - y) * SIZE + x) * 4;
      return 0.2126 * raw[offset] + 0.7152 * raw[offset + 1] + 0.0722 * raw[offset + 2];
    };
    const half = SIZE / 2;
    const radiusInPixels = DISC_RADIUS / TEXELS * half / (1.43 * Math.tan(20 * Math.PI / 180));
    let speckle = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const distance = Math.hypot(x + 0.5 - half, y + 0.5 - half);
        if (distance < radiusInPixels - 5 || distance > radiusInPixels + 1) continue;
        const neighbours = [];
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) neighbours.push(luminance(Math.min(SIZE - 1, Math.max(0, x + dx)), Math.min(SIZE - 1, Math.max(0, y + dy))));
        neighbours.sort((a, b) => a - b);
        if (luminance(x, y) - neighbours[12] > brightnessMargin) speckle++;
      }
    }
    return speckle;
  }, { brightnessMargin: margin, roughness });
}

test('metal with a bevelled normal map keeps a clean rim instead of one bright pixel per light', async (context) => {
  await withDevServerPage(context, async (page) => {
    const speckle = await countRimSpeckle(page);
    assert.ok(speckle <= MAXIMUM_SPECKLE_PIXELS, `${speckle} bright rim pixels, at most ${MAXIMUM_SPECKLE_PIXELS} expected; the direct specular of a normal-mapped shader must fade where the mapped normal varies across the pixel (NORMAL_MAP_SPECULAR_CODE in src/shaders.js)`);
  });
});

// #3142: at the narrowest highlight the material allows (roughness 0.075) the linear fade alone still left a bead wherever the normal
// turns fast across a pixel. Measured on this scene (GPU Chrome, bright means 25 above the neighbourhood median): 97 pixels before the
// knee of the fade, 67 after. The limit sits between the two. The linear fade cannot be rendered beside the cubic one in the same run
// (no switch in the shader, and a test-only one would add code to every normal-mapped shader), so the limit stays fixed.
const NARROW_HIGHLIGHT_ROUGHNESS = 0.075;
const MAXIMUM_NARROW_HIGHLIGHT_SPECKLE_PIXELS = 80;

test('a narrow highlight on a normal-mapped silhouette leaves fewer beads than the linear fade alone', async (context) => {
  await withDevServerPage(context, async (page) => {
    const speckle = await countRimSpeckle(page, 25, NARROW_HIGHLIGHT_ROUGHNESS);
    assert.ok(speckle <= MAXIMUM_NARROW_HIGHLIGHT_SPECKLE_PIXELS, `measured ${speckle} bright rim pixels at roughness ${NARROW_HIGHLIGHT_ROUGHNESS}, at most ${MAXIMUM_NARROW_HIGHLIGHT_SPECKLE_PIXELS} expected (on the GPU that set the limit: 97 with the linear fade alone, 67 with the knee); the specular fade must close where the normal variance across a pixel is large.`);
  });
});

// #4289: a curved bevelled metal lathe with a box-mapped procedural metal pattern under 8x MSAA and studio lighting
// produced bright single-pixel white beads along its bottom silhouette rim. Interpolating normals at the MSAA centroid,
// computing box-mapped normal variance and applying normalMapSpecularFade to skyReflection address them. A grazing blend
// of the mapped normal back to the geometric one was tried and dropped: under an HDRI it drew a bright line along the rim.
test('normal-mapped and box-mapped shaders interpolate normals at the MSAA centroid and fade environment specular (#4289)', () => {
  const vertex = createVertexShader(['normalMap', 'boxMapScale', TANGENT_FEATURE]);
  const fragment = createFragmentShader(['normalMap', 'boxMapScale', 'environmentMap', TANGENT_FEATURE]);
  assert.match(vertex, /centroid out vec3 worldNormal;/);
  assert.match(vertex, /centroid out vec3 boxPosition, boxNormal;/);
  assert.match(vertex, /centroid out vec4 worldTangent;/);
  assert.match(fragment, /centroid in vec3 worldNormal;/);
  assert.match(fragment, /centroid in vec3 boxPosition, boxNormal;/);
  assert.match(fragment, /centroid in vec4 worldTangent;/);
  assert.match(fragment, /skyReflection \*= normalMapSpecularFade;/);
});

const MAXIMUM_BEVEL_SILHOUETTE_BEADS = 8;

// Draws a curved box-mapped metal bevel under 8x MSAA, lit by studio lighting or by an HDRI (a bright sky over a dark floor), and
// returns the bright beads on the lower silhouette plus the bright pixels away from any dark edge. The second count keeps a black or
// washed-out frame from passing: the fix must remove the rim beads and leave the highlights on the face of the ring.
async function measureBevelSilhouette(page, useHdri) {
  return page.evaluate(async ({ useHdri }) => {
    const { lathe } = await import('/src/modeling.js');
    const { bakeMaterialPattern } = await import('/src/material-patterns.js');
    const { createEnvironmentMap } = await import('/src/environment.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    const profile = [
      [0.932, -0.045], [1.198, -0.045], [1.21, -0.033], [1.21, 0.033],
      [1.198, 0.045], [0.932, 0.045], [0.92, 0.033], [0.92, -0.033], [0.932, -0.045],
    ];
    const ring = lathe(profile, { segments: 112 });
    const baked = bakeMaterialPattern({
      type: 'metal',
      colors: [[0.14, 0.5, 0.78], [0.3, 0.74, 0.96]],
      size: 0.26,
      axis: 'x',
      bump: 0.24,
      resolution: 1024,
      seed: 28,
      mapping: 'box',
    });
    const WIDTH = 640;
    const HEIGHT = 360;
    const canvas = document.createElement('canvas');
    canvas.style.width = `${WIDTH}px`;
    canvas.style.height = `${HEIGHT}px`;
    document.body.append(canvas);
    const material = {
      tag: 'surface',
      color: [1, 1, 1],
      metallic: 0.84,
      roughness: 0.22,
      emission: 0,
      ...baked,
    };
    const part = {
      name: 'bevelled metal ring',
      geometry: ring,
      matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      material,
    };
    const sky = [0.06, 0.07, 0.09];
    const environment = {
      skyTop: sky,
      skyBottom: sky,
      lightDirection: [-0.48, 0.64, 0.60],
      keyIntensity: 2.9,
      ambientIntensity: 0.28,
      specularAntiAliasing: 0.72,
      pointLights: [{ position: [-6, 6, 8], intensity: 28 }, { position: [6, 5, 7], intensity: 24 }],
    };
    if (useHdri) {
      const MAP_WIDTH = 64;
      const MAP_HEIGHT = 32;
      const skyData = new Float32Array(MAP_WIDTH * MAP_HEIGHT * 3);
      for (let row = 0; row < MAP_HEIGHT; row++) {
        const color = row < MAP_HEIGHT / 2 ? [2.4, 2.6, 3] : [0.03, 0.03, 0.035];
        for (let column = 0; column < MAP_WIDTH; column++) skyData.set(color, (row * MAP_WIDTH + column) * 3);
      }
      environment.map = createEnvironmentMap({ width: MAP_WIDTH, height: MAP_HEIGHT, data: skyData, intensity: 1, showBackground: false });
    }
    const renderer = new CrucibleRenderer(canvas, [part], { samples: 8, pixelRatio: 1, ground: false, environment });
    renderer.resize();
    const frame = { eye: [0, 0.37, 2.35], target: [0, -0.02, 0], fov: 26, environment };
    renderer.render(frame);
    renderer.render(frame);
    const raw = new Uint8Array(WIDTH * HEIGHT * 4);
    renderer.context.readPixels(0, 0, WIDTH, HEIGHT, renderer.context.RGBA, renderer.context.UNSIGNED_BYTE, raw);
    const environmentActive = Boolean(renderer.activeMap);
    const luminance = (x, y) => {
      const offset = ((HEIGHT - 1 - y) * WIDTH + x) * 4;
      return 0.2126 * raw[offset] + 0.7152 * raw[offset + 1] + 0.0722 * raw[offset + 2];
    };
    let beads = 0;
    let interiorHighlights = 0;
    for (let y = 2; y < HEIGHT - 2; y++) {
      for (let x = 32; x < WIDTH - 32; x++) {
        const centre = luminance(x, y);
        if (centre <= 115) continue;
        const neighbours = [];
        let minimum = 255;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const value = luminance(x + dx, y + dy);
            neighbours.push(value);
            if (value < minimum) minimum = value;
          }
        }
        neighbours.sort((left, right) => left - right);
        if (minimum >= 75) interiorHighlights++;
        // A bead: a lone bright pixel on the lower silhouette, where the bottom chamfer meets the dark background.
        else if (y >= Math.floor(HEIGHT * 0.68) && centre - neighbours[4] > 25) beads++;
      }
    }
    // A dash: a pixel on the outermost rows of the lower silhouette, scanning up from the background, that is lighter than the
    // background under it. The background row sits three pixels above the bottom of the frame, below the ring.
    let rimDashes = 0;
    for (let x = 32; x < WIDTH - 32; x++) {
      const background = luminance(x, HEIGHT - 3);
      let y = HEIGHT - 4;
      while (y > HEIGHT * 0.5 && Math.abs(luminance(x, y) - background) < 3) y--;
      if (luminance(x, y) - background > 6) rimDashes++;
      if (luminance(x, y + 1) - background > 6) rimDashes++;
    }
    canvas.remove();
    return { beads, rimDashes, interiorHighlights, environmentActive };
  }, { useHdri });
}

// Measured on this scene (RTX 3060, ANGLE D3D11): about 53,500 bright face pixels under studio lighting and 61,000 under the HDRI.
// The floor sits at half of the smaller count, so a frame that loses its highlights fails.
const MINIMUM_BEVEL_INTERIOR_HIGHLIGHTS = 26000;
// #4315: about 280 light dashes under the HDRI and 240 under studio lighting before the grazing limit, 0 after (RTX 3060, ANGLE D3D11).
const MAXIMUM_BEVEL_RIM_DASHES = 20;

for (const [lighting, useHdri] of [['studio lighting', false], ['an HDRI', true]]) {
  test(`a curved box-mapped metal bevel keeps a clean silhouette rim and its highlights under 8x MSAA and ${lighting} (#4289)`, async (context) => {
    await withDevServerPage(context, async (page) => {
      const { beads, rimDashes, interiorHighlights, environmentActive } = await measureBevelSilhouette(page, useHdri);
      context.diagnostic(`${lighting}: ${beads} rim beads, ${rimDashes} rim dashes, ${interiorHighlights} interior highlight pixels`);
      assert.equal(environmentActive, useHdri, `the renderer must draw with ${useHdri ? 'the HDRI environment map' : 'studio lighting'} in this case`);
      assert.ok(beads <= MAXIMUM_BEVEL_SILHOUETTE_BEADS, `measured ${beads} bright silhouette rim beads under ${lighting}, at most ${MAXIMUM_BEVEL_SILHOUETTE_BEADS} expected (#4289)`);
      assert.ok(rimDashes <= MAXIMUM_BEVEL_RIM_DASHES, `measured ${rimDashes} light dashes on the outermost rows of the lower silhouette under ${lighting}, at most ${MAXIMUM_BEVEL_RIM_DASHES} expected: ensureValidReflection in src/shaders.js must give a normal that faces away from the eye the grazing limit, not a bend that follows the normal map (#4315)`);
      assert.ok(interiorHighlights >= MINIMUM_BEVEL_INTERIOR_HIGHLIGHTS, `measured ${interiorHighlights} bright pixels on the face of the ring under ${lighting}, at least ${MINIMUM_BEVEL_INTERIOR_HIGHLIGHTS} expected: the rim fix must not darken the highlights away from the silhouette`);
    });
  });
}
