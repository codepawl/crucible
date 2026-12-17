// What the fur passes on the GPU share: float textures that hold data, the posed surface as one of them, a program
// whose compile and link errors name the pass, and reading the state of the renderer's context so it can be put back.

export const DATA_WIDTH = 2048;

const TOGGLES = ['BLEND', 'CULL_FACE', 'DEPTH_TEST', 'SCISSOR_TEST', 'STENCIL_TEST', 'RASTERIZER_DISCARD'];

export function textureHeight(texels) {
  return Math.max(1, Math.ceil(texels / DATA_WIDTH));
}

export function floatTexture(context, width, height, data) {
  const texture = context.createTexture();
  context.bindTexture(context.TEXTURE_2D, texture);
  context.texImage2D(context.TEXTURE_2D, 0, context.RGBA32F, width, height, 0, context.RGBA, context.FLOAT, data);
  for (const [name, value] of [['TEXTURE_MIN_FILTER', 'NEAREST'], ['TEXTURE_MAG_FILTER', 'NEAREST'], ['TEXTURE_WRAP_S', 'CLAMP_TO_EDGE'], ['TEXTURE_WRAP_T', 'CLAMP_TO_EDGE']]) {
    context.texParameteri(context.TEXTURE_2D, context[name], context[value]);
  }
  return texture;
}

/** The surface vertices as texels (x, y, z, 0), rows of 2,048, into `out`. */
export function packSurface(positions, out) {
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    for (let axis = 0; axis < 3; axis++) out[vertex * 4 + axis] = positions[vertex * 3 + axis];
  }
  return out;
}

/** Compile and link a program; `label` names the pass in the error and `beforeLink` sets what must be set before linking. */
export function linkedProgram(context, vertexSource, fragmentSource, label, beforeLink) {
  const program = context.createProgram();
  for (const [type, source] of [[context.VERTEX_SHADER, vertexSource], [context.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = context.createShader(type);
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw new Error(`The ${label} shader did not compile: ${context.getShaderInfoLog(shader)}`);
    context.attachShader(program, shader);
    context.deleteShader(shader);
  }
  beforeLink?.(program);
  context.linkProgram(program);
  if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error(`The ${label} program did not link: ${context.getProgramInfoLog(program)}`);
  return program;
}

// What drawing into a texture changes on top of a pass that only writes buffers.
function savedTargets(context) {
  return {
    drawFramebuffer: context.getParameter(context.DRAW_FRAMEBUFFER_BINDING),
    readFramebuffer: context.getParameter(context.READ_FRAMEBUFFER_BINDING),
    packBuffer: context.getParameter(context.PIXEL_PACK_BUFFER_BINDING),
    unpackBuffer: context.getParameter(context.PIXEL_UNPACK_BUFFER_BINDING),
    viewport: context.getParameter(context.VIEWPORT),
    colorMask: context.getParameter(context.COLOR_WRITEMASK),
    enabled: TOGGLES.filter(name => context.isEnabled(context[name])),
  };
}

function restoreTargets(context, targets) {
  for (const name of targets.enabled) context.enable(context[name]);
  context.colorMask(...targets.colorMask);
  context.viewport(...targets.viewport);
  context.bindBuffer(context.PIXEL_UNPACK_BUFFER, targets.unpackBuffer);
  context.bindBuffer(context.PIXEL_PACK_BUFFER, targets.packBuffer);
  context.bindFramebuffer(context.READ_FRAMEBUFFER, targets.readFramebuffer);
  context.bindFramebuffer(context.DRAW_FRAMEBUFFER, targets.drawFramebuffer);
}

/**
 * Everything of the context a fur pass changes, read first so the renderer finds its own state again afterwards.
 * `units` are the texture units the pass binds. With `targets` the pass also draws into a texture or reads one back:
 * the framebuffers, the pixel buffers, the viewport, the colour mask and the tests that would drop pixels are read too,
 * and the tests and the pixel buffers are switched off for the pass.
 */
export function savedState(context, units, { targets = false } = {}) {
  const state = {
    program: context.getParameter(context.CURRENT_PROGRAM),
    vertexArray: context.getParameter(context.VERTEX_ARRAY_BINDING),
    arrayBuffer: context.getParameter(context.ARRAY_BUFFER_BINDING),
    activeTexture: context.getParameter(context.ACTIVE_TEXTURE),
    flipped: context.getParameter(context.UNPACK_FLIP_Y_WEBGL),
    textures: [],
    units,
    targets: targets ? savedTargets(context) : null,
  };
  for (const unit of units) {
    context.activeTexture(context.TEXTURE0 + unit);
    state.textures.push(context.getParameter(context.TEXTURE_BINDING_2D));
  }
  if (state.targets) {
    for (const name of state.targets.enabled) context.disable(context[name]);
    context.colorMask(true, true, true, true);
    context.bindBuffer(context.PIXEL_UNPACK_BUFFER, null);
    context.bindBuffer(context.PIXEL_PACK_BUFFER, null);
  }
  return state;
}

export function restoreState(context, state) {
  if (state.targets) restoreTargets(context, state.targets);
  state.units.forEach((unit, index) => {
    context.activeTexture(context.TEXTURE0 + unit);
    context.bindTexture(context.TEXTURE_2D, state.textures[index]);
  });
  context.activeTexture(state.activeTexture);
  context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, state.flipped);
  context.bindBuffer(context.ARRAY_BUFFER, state.arrayBuffer);
  context.bindVertexArray(state.vertexArray);
  context.useProgram(state.program);
}
