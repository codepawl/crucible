// Run from the repository root. A fresh page per case prevents render targets
// and the active WebGL context of a previous scene from affecting the next one.
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

async function measure({ name, width, backend, mode, samples, warmup }) {
  const { REFERENCE_SCENES } = await import('/bench/reference/scenes.js');
  const { createGlazeRenderer } = await import('/src/glaze-webgpu.js');
  const { coplanarMode } = await import('/src/coplanar-overlap.js');
  const { frameFlushes } = await import('/src/depth-layer.js');
  await import('/src/liquid-shader.js');
  const scene = await REFERENCE_SCENES[name.startsWith('glass-') ? 'glass' : name]();
  const outer = scene.parts.at(-1);
  if (name === 'glass-stretched') {
    outer.matrix[0] = 1.22;
    outer.matrix[4] = 0.16;
    outer.matrix[10] = 0.64;
  } else if (name === 'glass-nested') {
    const matrix = outer.matrix.slice();
    for (const index of [0, 5, 10]) matrix[index] = 0.58;
    scene.parts.push({ ...outer, name: 'liquid-core', matrix, material: {
      ...outer.material, ior: 1.33, attenuationColor: [0.25, 0.86, 1], attenuationDistance: 1,
    } });
  } else if (['glass-deep', 'glass-100', 'glass-1000'].includes(name)) {
    const { sphere } = await import('/src/geometry.js');
    const nested = name === 'glass-deep';
    const count = name === 'glass-1000' ? 1000 : 100;
    const columns = count === 1000 ? 40 : 10;
    const pitch = 1.8 / columns;
    const geometry = sphere(12, 8);
    scene.parts.pop();
    for (let i = 0; i < count; i++) {
      const matrix = outer.matrix.slice();
      for (const axis of [0, 5, 10]) matrix[axis] = nested ? 0.18 - i * 0.0014 : pitch * 0.46;
      if (!nested) {
        matrix[12] += pitch * (i % columns - (columns - 1) / 2);
        matrix[13] += pitch * (Math.floor(i / columns) - (count / columns - 1) / 2);
      }
      const material = nested && i === count - 1 ?
        { ...outer.material, attenuationColor: [0.001, 1, 1], attenuationDistance: 0.05 } : outer.material;
      scene.parts.push({ ...outer, name: 'lens' + i, geometry, matrix, material });
    }
  } else if (name === 'glass-open' || name === 'glass-cross') {
    const { box } = await import('/src/geometry.js');
    const mesh = box(0);
    if (name === 'glass-open') {
      outer.geometry = { ...mesh, indices: mesh.indices.slice(6) };
      outer.material = { ...outer.material, glassBoundary: 'repair' };
    } else {
      const positions = new Float32Array([...mesh.positions, ...mesh.positions]);
      for (let i = 0; i < mesh.positions.length; i++) positions[i] += i % 3 === 0 ? 0.35 : 0.25;
      const normals = new Float32Array([...mesh.normals, ...mesh.normals]);
      const indices = new Uint32Array([...mesh.indices, ...Array.from(mesh.indices, index => index + mesh.positions.length / 3)]);
      outer.geometry = { positions, normals, indices };
    }
  } else if (name === 'glass-coincident') {
    scene.parts.push({ ...outer, name: 'priority', material: {
      ...outer.material, dielectricPriority: 2, attenuationColor: [0.02, 1, 1], attenuationDistance: 1,
    } });
  } else if (name === 'glass-mesh') {
    const { sphere } = await import('/src/geometry.js');
    const mesh = sphere(8, 4);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const y = mesh.positions[i + 1];
      mesh.positions[i] *= 1 + y * 0.35;
      mesh.normals[i + 1] -= mesh.normals[i] * mesh.normals[i] * 0.35;
      mesh.normals[i] /= 1 + y * 0.35;
    }
    outer.geometry = { ...mesh };
  }
  const height = width * 9 / 16;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.cssText = 'width:' + width + 'px;height:' + height + 'px';
  document.body.append(canvas);
  const renderer = await createGlazeRenderer(canvas, scene.parts, {
    resolveCoplanar: coplanarMode(mode), backend, environment: scene.environment,
    ...(scene.shadow ? { shadowBounds: scene.shadow } : {}),
    hdr: true, ground: false, depth: backend === 'webgl2', pixelRatio: 1, samples: 4, world: true, memoryBudgetMiB: 2048,
  });
  try {
    const device = renderer.device;
    const context = renderer.context;
    const actual = device ? 'webgpu' : context instanceof WebGL2RenderingContext ? 'webgl2' : 'unknown';
    if (actual !== backend || renderer.samples !== 4) throw Error('Unexpected renderer or sample count ' + actual + ' ' + renderer.samples);
    const key = device ? scene.parts : renderer.sceneParts;
    const original = device ? renderer.frameFlush : frameFlushes.get(key);
    if (original?.mode !== mode) throw Error('Depth mode not active');
    let contacts = 0;
    const track = Object.assign((...args) => {
      const start = performance.now();
      const runs = original(...args);
      contacts += performance.now() - start;
      return runs;
    }, original);
    if (device) renderer.frameFlush = track;
    else frameFlushes.set(key, track);
    const pixel = new Uint8Array(4);
    const times = [];
    const cpu = [];
    const ranking = [];
    const eye = scene.camera.eye;
    let image;
    device?.pushErrorScope('validation');
    for (let i = -warmup; i < samples; i++) {
      const frame = { ...scene.camera, time: Math.max(i, 0) / 60, eye: [eye[0] + Math.sin(Math.max(0, i) * 0.18) * 0.05, eye[1], eye[2]] };
      contacts = 0;
      const start = performance.now();
      renderer.render(frame);
      const submitted = performance.now();
      if (i === -1) {
        if (canvas.width !== width || canvas.height !== height) throw Error('Backing size changed');
        const still = document.createElement('canvas');
        still.width = width;
        still.height = height;
        still.getContext('2d').drawImage(canvas, 0, 0);
        image = still.toDataURL().split(',')[1];
      }
      if (device) await device.queue.onSubmittedWorkDone();
      else context.readPixels(0, 0, 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel);
      const elapsed = performance.now() - start;
      if (i >= 0) {
        times.push(elapsed);
        cpu.push(submitted - start);
        ranking.push(contacts);
      }
    }
    const error = device ? await device.popErrorScope() : context.getError();
    if (error || context?.isContextLost?.()) throw Error(error?.message || 'GPU error ' + error);
    const quantile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
    const triangles = scene.parts.reduce((count, part) => count + part.geometry.indices.length / 3, 0);
    return {
      image, actual, height, triangles, parts: scene.parts.length, msaa: renderer.samples,
      median: quantile(times, 0.5), p95: quantile(times, 0.95), cpu: quantile(cpu, 0.5), contacts: quantile(ranking, 0.5),
      times, layers: renderer.depthReport.layers, warnings: [...new Set(renderer.depthReport.leftovers.map(note => note.reason + ' ' + note.part))],
    };
  } finally {
    renderer.dispose();
    canvas.remove();
  }
}

const output = resolve(process.env.OUT ?? 'artifacts/depth-bench');
function list(key, fallback, allowed = fallback) {
  const values = (process.env[key] ?? fallback).split(',');
  if (values.some(value => !allowed.split(',').includes(value))) throw Error('Choose ' + key + ' from ' + allowed);
  return [...new Set(values)];
}
const cases = [];
const referenceScenes = 'long-street,lit-interior,transparent-shadow,glass';
for (const name of list('SCENES', referenceScenes, referenceScenes + ',megacity-dusk,glass-stretched,glass-nested,glass-mesh,glass-deep,glass-100,glass-1000,glass-open,glass-cross,glass-coincident')) {
  for (const width of list('WIDTHS', '1920,2560,3840').map(Number)) {
    for (const backend of list('BACKENDS', 'webgpu,webgl2')) {
      for (const mode of list('MODES', 'realtime,accurate')) cases.push({ name, width, backend, mode });
    }
  }
}
const samples = Number(process.env.FRAMES ?? 21);
const warmup = Number(process.env.WARMUP ?? 5);
if (![samples, warmup].every(value => Number.isInteger(value) && value >= 1 && value <= 1000)) throw Error('Use 1 to 1000 samples and warmups.');
await mkdir(output, { recursive: true });
const variants = [];
async function start(root, folder, baseline = false) {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain', '--', 'src', 'bench/reference'], { cwd: root, encoding: 'utf8' }));
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  variants.push({ server, folder, results: [], commit, dirty, baseline });
  await mkdir(folder, { recursive: true });
  await server.listen();
}
let browser;
try {
  if (process.env.BASELINE) await start(resolve(process.env.BASELINE), resolve(output, 'before'), true);
  await start(process.cwd(), process.env.BASELINE ? resolve(output, 'after') : output);
  browser = await chromium.launch({
    channel: process.env.CHROME_PATH ? undefined : 'chrome',
    executablePath: process.env.CHROME_PATH,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=d3d11', '--disable-audio-output'],
  });
  if (process.env.REVERSE === '1') cases.reverse();
  for (const [index, config] of cases.entries()) {
    // Alternate which revision gets the warm GPU for each camera and resolution.
    for (const variant of index % 2 ? [...variants].reverse() : variants) await run(config, variant);
  }
  async function run(config, { server, folder, results, commit, dirty, baseline }) {
    const page = await browser.newPage();
    const label = Object.values(config).join('-');
    const heavy = baseline && process.env.SHORT_BASELINE === '1' && config.name === 'glass' && config.mode === 'accurate' && config.backend === 'webgpu';
    const count = heavy ? Math.min(5, samples) : samples;
    const settle = heavy ? Math.min(2, warmup) : warmup;
    try {
      await page.addInitScript(() => {
        Element.prototype.requestPointerLock = async () => {};
      });
      await page.route('**/depth-bench.html', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/depth-bench.html');
      const { image, ...result } = await page.evaluate(measure, { ...config, samples: count, warmup: settle });
      await writeFile(resolve(folder, label + '.png'), Buffer.from(image, 'base64'));
      results.push({ ...config, samples: count, warmup: settle, ...result });
      console.log(commit.slice(0, 9), dirty, label, result.triangles, result.median.toFixed(1), result.cpu.toFixed(1), result.contacts.toFixed(1), JSON.stringify(result.layers), result.warnings.length);
    } catch (error) {
      results.push({ ...config, error: error.message });
      console.error(label, error.message.slice(0, 1500));
      process.exitCode = 1;
    } finally {
      await page.close();
    }
    await writeFile(resolve(folder, 'timings.json'), JSON.stringify({ commit, dirty, chrome: browser.version(), warmup, samples, results }, null, 2));
  }
} finally {
  await browser?.close();
  for (const { server } of variants) await server.close();
}
