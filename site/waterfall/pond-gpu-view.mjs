import { ultra } from './quality.mjs';
import { gardenContacts } from './pond-contact.mjs';
import { createWebGpuFlipSplash } from '../../src/glaze-webgpu-flip-splash.js';
import { webGpuFlipRefraction } from '../../src/glaze-webgpu-flip-refraction.js';
import { createWebGpuFlipMesh } from '../../src/glaze-webgpu-flip-mesh.js';
import { buildVolume } from './pond-volume.mjs';
import { createWebGpuGlazeBackend } from '../../src/glaze-webgpu-canvas-backend.js';
import { createWebGpuWaveField, webGpuWaterOptics } from '../../src/glaze-webgpu-wave-field.js';
import { cascade, recessShelf, jets, shelves, surfaces, layers, flowRate, sections } from './pond-native.mjs';
import { gardenLife } from './pond-life.mjs';
import { mantle, iris, lid, skin, blink } from './pond-frog.mjs';
import { buildTree } from './pond-rays.mjs';
import { sphere } from '../../src/geometry.js';
import { mat4, mat3 } from 'gl-matrix';
import source from './pond-gpu-scene.wgsl?raw';
const element = (snippet) => document.querySelector(snippet),
  canvas = element('canvas');
export async function run(fail) {
  const query = new URLSearchParams(location.search);
  const detail = !query.has('wide');
  // The detail camera stays above the lower basin across its orbit.
  // Keep the live ray tree and airborne spray, but only solve the garden
  // contacts and film for the wide camera or the complete Ultra scene.
  const closeUp = detail && !ultra;
  const fps = 30;
  const duration = 8;
  const frames = fps * duration;
  const interval = 1000 / fps;
  const media = canvas.parentElement;
  const aspect = () => media.clientWidth / Math.max(1, media.clientHeight);
  const ratio = Math.max(0.25, Math.min(4, aspect()));
  const pixels = ultra ? 640 * 800 : 480 * 480;
  canvas.width = Math.round(Math.sqrt(pixels * ratio));
  canvas.height = Math.round(Math.sqrt(pixels / ratio));
  const rockResponse = await fetch('/showcase/waterfall/stone.json');
  if (!rockResponse.ok) throw Error('Unable to load the rock mesh.');
  const ROCK_DATA = await rockResponse.json();
  const backend = await createWebGpuGlazeBackend(canvas),
    { device, context, format } = backend;
  device.addEventListener('uncapturederror', (event) => fail(event.error));
  device.lost.then((event) => fail(new Error('WebGPU device lost ' + event.message)));
  const gpu = device.queue;
  const geometry = {};
  for (const [key, b64] of Object.entries(ROCK_DATA)) {
    const bytes = Uint8Array.from(atob(b64), (component) => component.charCodeAt(0));
    const bin = await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer();
    geometry[key] = key === 'indices' ? new Uint32Array(bin) : new Float32Array(bin);
  }
  const stone = {
    geometry,
    matrix: mat4.create(),
    material: {
      color: [0.09, 0.08, 0.07],
    },
    label: 'fallstone',
  };
  recessShelf(stone);
  const pool = cascade.parts.find((part) => part.label === 'waterfall-pool');
  const life = gardenLife(pool);
  life.parts = life.parts.filter((part) => !(part.label.startsWith('lily-') && part.material.tag === 'unlit'));
  const parts = [stone, ...shelves, ...life.parts, ...cascade.parts];
  const volume = buildVolume(device, stone, pool, shelves, surfaces, sections, flowRate);
  const contacts = closeUp ? null : gardenContacts(device, life);
  const splash = createWebGpuFlipSplash(device, {
    volume,
    obstacles: contacts?.obstacles,
    origin: [-0.43, -10.56],
    width: 0.77,
    level: 0.142,
    size: 320,
    fraction: 0.19,
    threshold: 0.55,
  });
  function rewind() {
    volume.reset();
    contacts?.reset();
    const encoder = device.createCommandEncoder();
    splash.reset(encoder);
    gpu.submit([encoder.finish()]);
    meshStep = -1;
  }
  const mesh = createWebGpuFlipMesh(device, {
    volume,
    particles: volume.particles,
    size: ultra ? [168, 108, 270] : [96, 64, 150],
    origin: [-0.418, 0.137, -11.035],
    cellSize: ultra ? 0.0036 : 0.0065,
    radius: ultra ? 0.00555 : 0.009,
    level: ultra ? 1.18 : 0.65,
    adaptive: true,
    strands: true,
    rounding: 0.76,
    exposure: ultra ? 0.016 : 0.025,
    minimumSpeed: 0.3,
    capacity: ultra ? 409600 : 196608,
  });
  let angle = 0,
    meshStep = -1;
  let elapsedLoops = 0;
  async function updateFalls(t) {
    const warmup = Math.round(1.25 * volume.frequency);
    const target = warmup + Math.round((t + duration * elapsedLoops) * volume.frequency);
    if (target < volume.step) rewind();
    while (volume.step < target) {
      const steps = Math.min(4, target - volume.step);
      const time = Math.max(0, (volume.step + steps - warmup) / volume.frequency);
      if (contacts) cascade.seek(time);
      contacts?.prepare(time, splash.ripple, steps / volume.frequency);
      volume.advance(steps, true, splash.update);
      if (contacts) contacts.respond(await splash.readContacts(), steps / volume.frequency);
    }
  }
  const impacts = jets.map(({ hit: [x, , z], width }, i) => {
    const layer = layers[i];
    const [x0, z0, size] = [
      [-0.43, -10.56, 0.77],
      [-0.233, -10.794, 0.215],
      [-0.178, -10.578, 0.233],
    ][layer];
    const radius = layer
      ? ((0.005 + width * 0.056) * 320) / size
      : Math.max(2.5, Math.min(10, (0.37 * width * 320) / size));
    return {
      u: (x - x0) / size,
      v: (z - z0) / size,
      radius,
      layer,
      aspect: layer ? Math.max(0.25, Math.min(8, (0.41 * width * 320) / (size * radius))) : 1,
    };
  });
  const field = createWebGpuWaveField(device, {
    impacts: impacts.filter((hit) => hit.layer !== 0),
    layers: 3,
    size: 320,
    foamDrift: [0.35, 0.77, 0.77],
  });
  function kind(part) {
    const snippet = part.material.snippet,
      g = part.geometry,
      label = part.label;
    if (label === 'riverbed') return 9;
    if (part === stone || label.startsWith('fallstone')) return 1;
    if (snippet === mantle) return 2;
    if (snippet === skin) return 3;
    if (snippet === iris) return 4;
    if (snippet === lid) return 5;
    if (label.startsWith('lily-')) {
      if (g.positions.length === 7257 * 3) return 6;
      if (g.positions.length === 589 * 3) return 7;
      if (snippet) return 8;
    }
    if (part === pool) return 10;
    if (label.startsWith('spillway')) return 11 + Number(label.slice(-1));
    if (/^waterfall-\d+$/.test(label)) return 14;
    if (label === 'waterfall-spray') return 15;
    if (label === 'waterfall-foam') return 16;
    return 0;
  }
  function buffer(size, usage) {
    return device.createBuffer({
      size,
      usage: usage | GPUBufferUsage.COPY_DST,
    });
  }
  const uniforms = buffer(160, GPUBufferUsage.UNIFORM);
  function batch(items) {
    const total = items.reduce((n, part) => n + part.geometry.positions.length / 3, 0);
    const data = new Float32Array(total * 16),
      index = new Uint32Array(items.reduce((n, part) => n + part.geometry.indices.length, 0));
    let cursor = 0,
      j = 0;
    const writes = items.map((part) => {
      const { geometry: g, matrix: _material, material } = part,
        offset = cursor,
        id = kind(part);
      for (const k of g.indices) index[j++] = k + offset;
      const count = g.positions.length / 3;
      cursor += count;
      for (let i = 0; i < count; i++) {
        const baseOffset = (offset + i) * 16;
        data[baseOffset + 3] = id;
        data[baseOffset + 7] = part === stone ? 0 : material.emission || 0;
        for (let k = 0; k < 3; k++) data[baseOffset + 8 + k] = g.colors?.[3 * i + k] ?? material.color?.[k] ?? 1;
        data[baseOffset + 11] = material.snippet?.uniforms?.sheetDepth?.value || 0;
        data[baseOffset + 12] = g.uvs?.[2 * i] ?? 0;
        data[baseOffset + 13] = g.uvs?.[2 * i + 1] ?? 0;
        data[baseOffset + 14] = material.snippet?.uniforms?.flightTime?.value || 0;
        data[baseOffset + 15] = material.snippet?.uniforms?.jetSpeed?.value || 0;
      }
      const nm = mat3.create();
      const waveScale =
        id === 10 || id === 16
          ? Float32Array.from(
              {
                length: count,
              },
              (_, i) => {
                const x = g.positions[i * 3],
                  z = g.positions[i * 3 + 2];
                const main = (0.062 - Math.hypot(x + 0.164, z + 10.157)) / 0.017;
                const flower = (0.042 - Math.hypot(x + 0.091, z + 10.172)) / 0.013;
                return 0.43 + 0.57 * Math.max(0, Math.min(1, Math.max(main, flower)));
              },
            )
          : null;
      return () => {
        mat3.normalFromMat4(nm, _material);
        const weights = part.morph?.weights;
        for (let i = 0; i < count; i++) {
          const a = 3 * i,
            baseOffset = (offset + i) * 16;
          if (part.filmDepth) data[baseOffset + 15] = part.filmDepth[i];
          let x = g.positions[a],
            y = g.positions[a + 1],
            z = g.positions[a + 2];
          if (weights)
            for (let k = 0; k < weights.length; k++) {
              const displacement = g.morphTargets[k].positions,
                w = weights[k] * (waveScale?.[i] ?? 1);
              x += w * displacement[a];
              y += w * displacement[a + 1];
              z += w * displacement[a + 2];
            }
          const n = g.normals;
          for (let k = 0; k < 3; k++) {
            data[baseOffset + k] = _material[k] * x + _material[k + 4] * y + _material[k + 8] * z + _material[k + 12];
            data[baseOffset + 4 + k] = nm[k] * n[a] + nm[k + 3] * n[a + 1] + nm[k + 6] * n[a + 2];
          }
        }
      };
    });
    const vb = buffer(data.byteLength, GPUBufferUsage.VERTEX),
      ib = buffer(index.byteLength, GPUBufferUsage.INDEX);
    gpu.writeBuffer(ib, 0, index);
    return {
      update() {
        for (const fragment of writes) fragment();
        gpu.writeBuffer(vb, 0, data);
      },
      draw(pass) {
        pass.setVertexBuffer(0, vb);
        pass.setIndexBuffer(ib, 'uint32');
        pass.drawIndexed(index.length);
      },
    };
  }
  const background = {
    ...stone,
    matrix: mat4.fromTranslation(mat4.create(), [0.084, 0.206, -1.03]),
  };
  let seed = 177;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const pebble = sphere(16, 10),
    river = [];
  for (let j = 0; j < 108; j++) {
    const x = -0.214 + rnd() * 0.356,
      z = -10.186 + 0.19 * rnd();
    const radius = 0.008 + 0.019 * rnd();
    const matrix = mat4.fromTranslation(mat4.create(), [x, 0.065 + rnd() * 0.024, z]);
    mat4.rotateY(matrix, matrix, 6.28 * rnd());
    mat4.rotateX(matrix, matrix, 0.21 * rnd());
    mat4.scale(matrix, matrix, [radius, 0.51 * radius, radius * 0.76]);
    const value = 0.024 + 0.079 * rnd();
    river.push({
      geometry: pebble,
      label: 'riverbed',
      matrix,
      material: {
        color: [value, 0.88 * value, 0.65 * value],
      },
    });
  }
  const tree = buildTree([...parts, ...river].filter((part) => !/^waterfall-[0-9]+$/.test(part.label)));
  const rays = buffer(tree.data.byteLength, GPUBufferUsage.STORAGE);
  gpu.writeBuffer(rays, 0, tree.data);
  const land = batch([stone, ...shelves, background, ...river]),
    animals = batch(life.parts),
    beads = contacts && batch(contacts.beads),
    water = batch(cascade.parts.filter((part) => kind(part) < 11));
  land.update();
  const shader = device.createShaderModule({
    code: webGpuWaterOptics + webGpuFlipRefraction + ' const internalBounces = ' + (ultra ? '3u' : '1u') + ';' + source,
  });
  const errors = (await shader.getCompilationInfo()).messages.filter((event) => event.type === 'error');
  if (errors.length)
    throw Error(
      errors
        .map((event) => event.lineNum + ': ' + event.message)
        .join('\n')
        .slice(0, 1800),
    );
  const dim = [canvas.width, canvas.height],
    hdr = 'rgba16float',
    depth = 'depth32float';
  function tex(format, size = dim) {
    return device.createTexture({
      size,
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST,
    });
  }
  const shadow = tex(depth, ultra ? [1024, 1024] : [512, 512]),
    scene = tex(hdr),
    opaque = tex(hdr),
    depthTex = tex(depth),
    sceneDepth = tex(depth);
  const blend = {
    color: {
      srcFactor: 'src-alpha',
      dstFactor: 'one-minus-src-alpha',
    },
    alpha: {
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
    },
  };
  async function pipe(v, fragment, keys, write = true) {
    const post = v === 'screen';
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module: shader,
        entryPoint: v,
        buffers: post
          ? []
          : [
              {
                arrayStride: v === 'meshVertex' || v === 'mist' ? 32 : 64,
                stepMode: v === 'mist' ? 'instance' : 'vertex',
                attributes: (v === 'meshVertex' || v === 'mist' ? [0, 1] : [0, 1, 2, 3]).map((i) => ({
                  shaderLocation: i,
                  offset: 16 * i,
                  format: 'float32x4',
                })),
              },
            ],
      },
      ...(fragment
        ? {
            fragment: {
              module: shader,
              entryPoint: fragment,
              targets: fragment === 'cascadeDepth' ? [] : [
                {
                  format: post ? format : hdr,
                  ...(!write
                    ? {
                        blend,
                      }
                    : {}),
                },
              ],
            },
          }
        : {}),
      ...(!post
        ? {
            depthStencil: {
              format: depth,
              depthWriteEnabled: write,
              depthCompare: 'less-equal',
            },
          }
        : {}),
    });
    const binds = new Map();
    return (pass) => {
      if (!binds.has(field.current)) {
        const resources = [
          uniforms,
          field.current,
          opaque,
          sceneDepth,
          shadow,
          rays,
          scene,
          volume.grid,
          volume.field,
          volume.initial,
          mesh.grid,
          mesh.density,
          splash.waves,
          volume.bed,
        ];
        binds.set(
          field.current,
          device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: keys.map((binding) => {
              const r = resources[binding];
              return {
                binding,
                resource: r.createView
                  ? r.createView()
                  : {
                      buffer: r,
                    },
              };
            }),
          }),
        );
      }
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, binds.get(field.current));
    };
  }
  const [sun, solid, liquid, spray, droplets, dew, post, prepass] = await Promise.all([
    pipe('shadeVertex', null, [0]),
    pipe('vertex', 'solid', [0, 4]),
    pipe('waterVertex', 'liquid', [0, 1, 4, 5, 7, 8, 9, 12, 13]),
    pipe('meshVertex', 'cascadeColor', [0, 2, 4, 5, 7, 8, 10, 11, 13]),
    pipe('mist', 'droplet', [0], false),
    pipe('vertex', 'dewColor', [0, 2]),
    pipe('screen', 'grade', [0, 6]),
    pipe('meshVertex', 'cascadeDepth', [0, 7, 13]),
  ]);
  const light = mat4.lookAt([], [-1.11, 1.144, -10.686], [-0.06, 0.34, -10.465], [0, 1, 0]);
  const shadowVP = mat4.multiply([], mat4.orthoZO([], -0.63, 0.63, -0.63, 0.63, 0.05, 3), light);
  let shadowReady = false;
  let previousFrame;
  let optics = true;
  async function drawFrame(i) {
    const targetStep = 96 + Math.round(i * 120 / fps);
    if (targetStep < field.step) field.reset();
    if (!closeUp) field.advance(targetStep - field.step);
    const t = i / fps;
    const ease = (a) => {
      a = Math.max(0, Math.min(1, a));
      return a * a * (3 - 2 * a);
    };
    const progress = ease((t - 0.45) / 2.55),
      r = ease((t - 3) / 3.9);
    const eye = [
      -0.51 + 0.19 * progress + 0.07 * r,
      0.54 - 0.157 * progress - 0.092 * r,
      -9.29 - 0.32 * progress - 0.255 * r,
    ];
    const aim = [-0.048 - 0.016 * progress - 0.037 * r, 0.224 - 0.06 * progress - 0.055 * r, -10.39 + 0.112 * r];
    if (detail) {
      const pan = ease(t / 7.9);
      aim.splice(0, 3, -0.167 + 0.017 * pan, 0.344 - 0.006 * pan, -10.455);
      eye.splice(
        0,
        3,
        aim[0] - 0.179 + 0.182 * pan,
        aim[1] + 0.114 - 0.054 * pan,
        aim[2] + 0.438 - 0.054 * Math.sin(pan * Math.PI),
      );
    }
    if (angle) {
      const x = eye[0] - aim[0],
        z = eye[2] - aim[2];
      eye[0] = aim[0] + x * Math.cos(angle) + z * Math.sin(angle);
      eye[2] = aim[2] + z * Math.cos(angle) - x * Math.sin(angle);
    }
    const view = mat4.lookAt([], eye, aim, [0, 1, 0]);
    const vp = mat4.multiply(
      [],
      mat4.perspectiveZO([], ((detail ? 28 : 33 - 2 * progress - 2 * r) * Math.PI) / 180, aspect(), 0.01, 8),
      view,
    );
    gpu.writeBuffer(uniforms, 0, new Float32Array([...vp, ...shadowVP, ...eye, t, blink(t), +optics, ...dim]));
    await updateFalls(t);
    cascade.seek(t);
    if (contacts) contacts.display(t);
    else life.seek(t);
    tree.refit(t);
    gpu.writeBuffer(rays, 0, tree.data, 0, tree.rows * 4096);
    if (!closeUp) {
      animals.update();
      beads.update();
      water.update();
    }
    const encoder = device.createCommandEncoder();
    if (meshStep !== volume.step) {
      mesh.update(encoder);
      meshStep = volume.step;
    }
    const z = (tex, depthLoadOp = 'clear') => ({
      view: tex.createView(),
      depthClearValue: 1,
      depthLoadOp,
      depthStoreOp: 'store',
    });
    const color = (tex, loadOp = 'clear') => ({
      view: tex.createView(),
      loadOp,
      storeOp: 'store',
      clearValue: [0.014, 0.021, 0.023, 1],
    });
    let pass;
    if (!shadowReady) {
      pass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: z(shadow),
      });
      sun(pass);
      land.draw(pass);
      if (!closeUp) animals.draw(pass);
      pass.end();
      shadowReady = closeUp;
    }
    pass = encoder.beginRenderPass({
      colorAttachments: [color(scene)],
      depthStencilAttachment: z(depthTex),
    });
    solid(pass);
    land.draw(pass);
    if (!closeUp) animals.draw(pass);
    pass.end();
    if (!closeUp) {
      encoder.copyTextureToTexture(
        {
          texture: scene,
        },
        {
          texture: opaque,
        },
        dim,
      );
      encoder.copyTextureToTexture(
        {
          texture: depthTex,
        },
        {
          texture: sceneDepth,
        },
        dim,
      );
      pass = encoder.beginRenderPass({
        colorAttachments: [color(scene, 'load')],
        depthStencilAttachment: z(depthTex, 'load'),
      });
      liquid(pass);
      water.draw(pass);
      pass.end();
    }
    encoder.copyTextureToTexture(
      {
        texture: scene,
      },
      {
        texture: opaque,
      },
      dim,
    );
    if (closeUp) {
      pass = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: z(depthTex, 'load') });
      prepass(pass);
      mesh.draw(pass);
      pass.end();
    }
    pass = encoder.beginRenderPass({
      colorAttachments: [color(scene, 'load')],
      depthStencilAttachment: z(depthTex, 'load'),
    });
    if (beads) {
      dew(pass);
      beads.draw(pass);
    }
    spray(pass);
    mesh.draw(pass);
    droplets(pass);
    splash.draw(pass);
    pass.end();
    pass = encoder.beginRenderPass({
      colorAttachments: [color(context.getCurrentTexture())],
    });
    post(pass);
    pass.draw(3);
    pass.end();
    gpu.submit([encoder.finish()]);
    // Allow one frame of overlap, without letting input queue behind the GPU.
    if (closeUp) {
      const submitted = gpu.onSubmittedWorkDone();
      await previousFrame;
      previousFrame = submitted;
    }
  }
  const start = Math.max(0, Math.min(frames - 1, parseInt(query.get('frame')) || 0));
  let frame = start,
    playing = !query.has('paused'),
    busy = false,
    last = performance.now() - interval;
  const clampOrbit = (value) => Math.max(-0.49, Math.min(0.58, Number(value) || 0));
  angle = clampOrbit(query.get('orbit'));
  const flowControl = element('#flow');
  flowControl.value = String(flowRate * 1000);
  element('#play').textContent = playing ? 'Pause' : 'Play';
  const quality = element('#quality');
  quality.onchange = flowControl.onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set('live', '1');
    url.searchParams.set('quality', quality.value);
    url.searchParams.set('flow', flowControl.value);
    url.searchParams.set('frame', frame);
    url.searchParams.set('orbit', angle);
    if (!playing) url.searchParams.set('paused', '1');
    else url.searchParams.delete('paused');
    location.replace(url);
  };
  // Keep only the latest requested pose during a drag. Each physics step
  // already waits for contact readback before the next frame can submit.
  let pending = null;
  let requested = null;
  async function drain() {
    try {
      while (requested !== null) {
        const next = requested;
        requested = null;
        await drawFrame(next);
      }
    } catch (error) {
      playing = false;
      fail(error);
    } finally {
      pending = null;
    }
  }
  function render(i) {
    requested = i;
    pending ??= drain();
    return pending;
  }
  const show = (i) => {
    frame = i;
    element('#scrub').value = i;
    return render(i);
  };
  {
    let anchor = 0,
      queued = false;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    function orbit(value) {
      angle = clampOrbit(value);
      if (playing || queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        render(frame);
      });
    }
    canvas.onpointerdown = (event) => {
      anchor = angle + (event.clientX / canvas.clientWidth) * 1.2;
      canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) orbit(anchor - (event.clientX / canvas.clientWidth) * 1.2);
    };
    let previousAspect = aspect();
    new ResizeObserver(() => {
      if (previousAspect === aspect()) return;
      previousAspect = aspect();
      orbit(angle);
    }).observe(media);
    canvas.ondblclick = () => orbit(0);
  }
  element('#play').onclick = () => {
    playing = !playing;
    last = performance.now() - interval;
    element('#play').textContent = playing ? 'Pause' : 'Play';
  };
  element('#scrub').onchange = (event) => {
    playing = false;
    element('#play').textContent = 'Play';
    elapsedLoops = 0;
    show(+event.target.value);
  };
  element('#wet').onclick = () => {
    optics = !optics;
    element('#wet').textContent = 'Optics ' + (optics ? 'on' : 'off');
    render(frame);
  };
  function tick(t) {
    if (!document.hidden && playing && !busy && t - last >= interval - 0.8) {
      last = Math.max(last + interval, t - interval);
      busy = true;
      // Loop the camera without resetting a running FLIP volume.
      if (closeUp && frame === frames - 1) elapsedLoops++;
      show((frame + 1) % frames).then(() => {
        busy = false;
      });
    }
    requestAnimationFrame(tick);
  }
  await show(start);
  await gpu.onSubmittedWorkDone();
  requestAnimationFrame(tick);
}
